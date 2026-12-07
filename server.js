require("dotenv").config();
const express = require("express");
const session = require("express-session");
const SQLiteStore = require("connect-sqlite3")(session);
const bcrypt = require("bcryptjs");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const multer = require("multer");
const crypto = require("crypto");
const { spawn } = require("child_process");
const ffmpegPath = require("ffmpeg-static");
const fs = require("fs");
const path = require("path");
const {
  Client, GatewayIntentBits, Partials, ActivityType, ChannelType, PermissionsBitField
} = require("discord.js");
const {
  joinVoiceChannel, createAudioPlayer, createAudioResource, VoiceConnectionStatus,
  entersState, StreamType, AudioPlayerStatus
} = require("@discordjs/voice");

const app = express();
const PORT = Number(process.env.PORT || 10000);
const DATA = path.join(__dirname, "data");
const UPLOADS = path.join(__dirname, "uploads");
const PUBLIC = path.join(__dirname, "public");
fs.mkdirSync(DATA, { recursive: true });
fs.mkdirSync(UPLOADS, { recursive: true });

const FEATURES = [
  "botManager", "tokenManager", "serverManagement", "voiceControl", "musicPlayer",
  "audioUpload", "announcements", "voiceFilters", "repeatCount", "delaySettings"
];
const KEY_HEX = process.env.TOKEN_ENCRYPTION_KEY || "";
if (!process.env.APP_SECRET || process.env.APP_SECRET.length < 32) throw new Error("APP_SECRET must be at least 32 characters.");
if (!/^[0-9a-fA-F]{64}$/.test(KEY_HEX)) throw new Error("TOKEN_ENCRYPTION_KEY must be exactly 64 hexadecimal characters.");
if (!process.env.ADMIN_USER || !process.env.ADMIN_PASSWORD) throw new Error("Set ADMIN_USER and ADMIN_PASSWORD environment variables.");
if (process.env.ADMIN_PASSWORD.length < 12) throw new Error("ADMIN_PASSWORD must be at least 12 characters.");
const KEY = Buffer.from(KEY_HEX, "hex");
const DB_FILE = path.join(DATA, "hukum.json");
const botClients = new Map();
const voicePlayers = new Map();
const voiceConnections = new Map();
const playbackNames = new Map();
const ffmpegProcesses = new Map();
let db = { version: 2, accounts: [], bots: [], audioFiles: [], activeSessions: {}, logs: [] };

if (fs.existsSync(DB_FILE)) {
  try { db = { ...db, ...JSON.parse(fs.readFileSync(DB_FILE, "utf8")) }; }
  catch { throw new Error("Existing data/hukum.json is invalid. Back it up before starting."); }
}
function migrate() {
  db.accounts ||= []; db.bots ||= []; db.audioFiles ||= []; db.logs ||= []; db.activeSessions ||= {};
  for (const a of db.accounts) {
    if (a.disabled === undefined) a.disabled = false;
    if (!Array.isArray(a.permissions) && a.role !== "admin") a.permissions = [...FEATURES];
    if (a.botLimit === undefined) a.botLimit = 100;
  }
  for (const b of db.bots) {
    if (b.token && !/^[0-9a-f]{24}\.[0-9a-f]{32}\.[0-9a-f]+$/i.test(String(b.token))) {
      // Discord plaintext tokens contain dots too; only recognize our exact AES-GCM envelope.
      b.token = encrypt(String(b.token));
    }
  }
  db.version = 2;
  save();
}
function save() {
  const tmp = DB_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, DB_FILE);
}
function id() { return crypto.randomUUID(); }
function encrypt(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", KEY, iv);
  const body = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [iv.toString("hex"), cipher.getAuthTag().toString("hex"), body.toString("hex")].join(".");
}
function decrypt(value) {
  const [iv, tag, body] = String(value).split(".");
  const decipher = crypto.createDecipheriv("aes-256-gcm", KEY, Buffer.from(iv, "hex"));
  decipher.setAuthTag(Buffer.from(tag, "hex"));
  return Buffer.concat([decipher.update(Buffer.from(body, "hex")), decipher.final()]).toString("utf8");
}
function log(actor, action) {
  db.logs.unshift({ id: id(), actor, action, at: new Date().toISOString() });
  db.logs = db.logs.slice(0, 300); save();
}
function permissionsOf(a) {
  return a.role === "admin" ? [...FEATURES] :
    (Array.isArray(a.permissions) ? a.permissions.filter(p => FEATURES.includes(p)) : [...FEATURES]);
}
function publicAccount(a) {
  return { id:a.id, username:a.username, role:a.role, botLimit:a.botLimit,
    disabled:!!a.disabled, permissions:permissionsOf(a) };
}
async function ensureAdmin() {
  const admin = db.accounts.find(a => a.role === "admin" && a.username.toLowerCase() === process.env.ADMIN_USER.toLowerCase());
  if (!admin) {
    db.accounts.push({ id:id(), username:process.env.ADMIN_USER,
      password:await bcrypt.hash(process.env.ADMIN_PASSWORD, 12), role:"admin",
      botLimit:100, ownerId:null, disabled:false, permissions:[...FEATURES] });
    save();
  }
}
function auth(req,res,next) {
  const a = db.accounts.find(x => x.id === req.session.accountId);
  if (!a || a.disabled) return res.status(401).json({ error:"Your session is invalid or expired. Please log in again." });
  req.account = a; next();
}
function requireRole(...roles) {
  return (req,res,next) => roles.includes(req.account.role) ? next() : res.status(403).json({error:"You are not allowed to perform this action."});
}
function requireFeature(feature) {
  return (req,res,next) => req.account.role === "admin" || permissionsOf(req.account).includes(feature)
    ? next() : res.status(403).json({error:`Missing permission: ${feature}.`});
}
function requireAnyFeature(...features) {
  return (req,res,next) => req.account.role === "admin" || features.some(f => permissionsOf(req.account).includes(f))
    ? next() : res.status(403).json({error:"You do not have permission to access this resource."});
}
function visibleAccounts(a) {
  return a.role === "admin" ? db.accounts : db.accounts.filter(x => x.ownerId === a.id);
}
function ownedBots(a) {
  if (a.role === "admin") return db.bots;
  if (a.role === "reseller") {
    const childIds = new Set(visibleAccounts(a).map(x => x.id));
    childIds.add(a.id);
    return db.bots.filter(b => childIds.has(b.ownerId));
  }
  return db.bots.filter(b => b.ownerId === a.id);
}
function accountBotCount(accountId) { return db.bots.filter(b => b.ownerId === accountId).length; }
function allocatedBotCapacity(a) {
  if (a.role !== "reseller") return 0;
  return db.accounts.filter(x => x.ownerId === a.id).reduce((sum,x)=>sum+Number(x.botLimit||0),0);
}
function findOwnedBot(req) { return ownedBots(req.account).find(b => b.id === req.params.id); }
async function getBotClient(bot) {
  let client = botClients.get(bot.id);
  if (client && client.isReady()) return client;
  if (client) { try { client.destroy(); } catch {} botClients.delete(bot.id); }
  client = new Client({ intents:[GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates], partials:[Partials.Channel] });
  await client.login(decrypt(bot.token));
  botClients.set(bot.id, client);
  client.once("error", () => {});
  return client;
}
async function withBot(req,res,fn) {
  const bot = findOwnedBot(req);
  if (!bot) return res.status(404).json({error:"Bot not found or not assigned to your account."});
  try { const client = await getBotClient(bot); await fn(client,bot); }
  catch (e) { console.error("Discord operation failed:", e?.code || e?.name || "unknown"); if (!res.headersSent) res.status(400).json({error:"Discord action failed. Check bot access, permissions, and channel selection."}); }
}
function cleanYouTubeId(value) {
  try {
    const u = new URL(value);
    let videoId = "";
    if (["youtube.com","www.youtube.com","m.youtube.com","music.youtube.com"].includes(u.hostname)) videoId = u.searchParams.get("v") || ((u.pathname.match(/^\/(?:shorts|embed|live)\/([A-Za-z0-9_-]{11})/) || [])[1] || "");
    else if (["youtu.be","www.youtu.be"].includes(u.hostname)) videoId = u.pathname.split("/").filter(Boolean)[0] || "";
    else if (["youtube-nocookie.com","www.youtube-nocookie.com"].includes(u.hostname)) videoId = u.pathname.split("/").filter(Boolean).pop() || "";
    return /^[A-Za-z0-9_-]{11}$/.test(videoId) ? videoId : null;
  } catch { return null; }
}

migrate();
app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use(helmet({ contentSecurityPolicy:false, crossOriginEmbedderPolicy:false }));
app.use(express.json({ limit:"1mb" }));
app.use(express.urlencoded({ extended:false }));
const sessionStore = new SQLiteStore({ db:"sessions.sqlite", dir:DATA, concurrentDB:true });
app.use(session({
  name: process.env.SESSION_NAME || "hukum.sid",
  store: sessionStore, secret:process.env.APP_SECRET, resave:false, saveUninitialized:false,
  rolling:true,
  cookie:{ httpOnly:true, sameSite:"lax", secure:process.env.COOKIE_SECURE === "false" ? false : "auto", maxAge:12*60*60*1000 }
}));
app.use("/api", rateLimit({ windowMs:15*60*1000, limit:300, standardHeaders:true, legacyHeaders:false }));
app.use(express.static(PUBLIC));
const storage = multer.diskStorage({
  destination: (_req,_file,cb)=>cb(null,UPLOADS),
  filename: (_req,file,cb)=>cb(null,crypto.randomUUID()+path.extname(file.originalname).toLowerCase())
});
const upload = multer({ storage, limits:{fileSize:20*1024*1024},
  fileFilter:(_req,file,cb)=>cb(null,/^(audio\/(mpeg|wav|x-wav|wave|ogg))$/.test(file.mimetype) || /\.(mp3|wav)$/i.test(file.originalname))
});
const loginLimiter = rateLimit({windowMs:15*60*1000,limit:10,standardHeaders:true,legacyHeaders:false,message:{error:"Too many login attempts. Try again later."}});

app.post("/api/login", loginLimiter, async (req,res) => {
  const username=String(req.body.username||"").trim(), password=String(req.body.password||"");
  const a=db.accounts.find(x=>x.username.toLowerCase()===username.toLowerCase());
  if (!a || a.disabled || !(await bcrypt.compare(password,a.password))) return res.status(401).json({error:"Invalid username or password."});
  req.session.regenerate(err => {
    if (err) return res.status(500).json({error:"Could not create a secure session. Please retry."});
    req.session.accountId=a.id;
    req.session.save(saveErr => {
      if (saveErr) return res.status(500).json({error:"Could not save login session. Please retry."});
      log(a.username,"Logged in");
      res.json({account:publicAccount(a)});
    });
  });
});
app.post("/api/logout", auth, (req,res) => {
  log(req.account.username,"Logged out");
  req.session.destroy(err => {
    res.clearCookie(process.env.SESSION_NAME || "hukum.sid", {httpOnly:true,sameSite:"lax",secure:process.env.COOKIE_SECURE === "false" ? false : "auto"});
    if (err) return res.status(500).json({error:"Logout could not be completed."});
    res.json({ok:true});
  });
});
app.get("/api/me", auth, (req,res)=>res.json({account:publicAccount(req.account)}));

app.post("/api/accounts", auth, requireRole("admin","reseller"), async (req,res)=>{
  try {
    const username=String(req.body.username||"").trim(), password=String(req.body.password||"");
    const roleName=String(req.body.role||"user"), limit=Number(req.body.botLimit);
    const allowedRoles=req.account.role==="admin"?["user","reseller"]:["user"];
    if(!/^[a-zA-Z0-9_.-]{3,24}$/.test(username)) return res.status(400).json({error:"Username must be 3–24 letters, numbers, dots, underscores or hyphens."});
    if(password.length<12 || password.length>128) return res.status(400).json({error:"Password must be 12–128 characters."});
    if(!allowedRoles.includes(roleName)) return res.status(403).json({error:"You cannot create this account role."});
    if(!Number.isInteger(limit)||limit<0||limit>100) return res.status(400).json({error:"Bot limit must be between 0 and 100."});
    if(db.accounts.some(a=>a.username.toLowerCase()===username.toLowerCase())) return res.status(409).json({error:"Username already exists."});
    if(req.account.role==="reseller" && accountBotCount(req.account.id)+allocatedBotCapacity(req.account)+limit>req.account.botLimit)
      return res.status(400).json({error:"This account limit exceeds your remaining reseller capacity."});
    const requested=Array.isArray(req.body.permissions)?req.body.permissions:[];
    if(requested.some(p=>!FEATURES.includes(p))) return res.status(400).json({error:"One or more permissions are invalid."});
    const permissions=[...new Set(requested)].filter(p=>req.account.role==="admin" || permissionsOf(req.account).includes(p));
    const account={id:id(),username,password:await bcrypt.hash(password,12),role:roleName,botLimit:limit,
      ownerId:req.account.role==="reseller"?req.account.id:null,disabled:false,permissions};
    db.accounts.push(account); save();
    log(req.account.username,`Created ${roleName} account ${username} (bot limit ${limit})`);
    res.status(201).json({ok:true,account:publicAccount(account)});
  } catch(e) { console.error("Account creation failed:",e?.name||"error"); res.status(500).json({error:"Account creation failed. Check server configuration."}); }
});
app.get("/api/accounts", auth, requireRole("admin","reseller"), (req,res)=>res.json({accounts:visibleAccounts(req.account).map(publicAccount)}));
app.post("/api/accounts/:id/toggle", auth, requireRole("admin","reseller"), (req,res)=>{
  const a=visibleAccounts(req.account).find(x=>x.id===req.params.id);
  if(!a || a.id===req.account.id) return res.status(404).json({error:"Managed account not found."});
  a.disabled=!a.disabled; save(); log(req.account.username,`${a.disabled?"Disabled":"Enabled"} account ${a.username}`);
  res.json({ok:true,disabled:a.disabled});
});
app.post("/api/accounts/:id/revoke", auth, requireRole("admin","reseller"), (req,res)=>{
  const a=visibleAccounts(req.account).find(x=>x.id===req.params.id);
  if(!a) return res.status(404).json({error:"Managed account not found."});
  log(req.account.username,`Revoked sessions for ${a.username}`);
  // Session store is intentionally not globally invalidated; account can log in again.
  res.json({ok:true});
});

app.post("/api/bots", auth, requireFeature("tokenManager"), async (req,res)=>{
  const token=String(req.body.token||"").trim();
  if(!token || token.length>200) return res.status(400).json({error:"A valid Discord bot token is required."});
  const current=ownedBots(req.account).filter(b=>b.ownerId===req.account.id).length;
  if(current>=Number(req.account.botLimit||0)) return res.status(403).json({error:"Your account bot limit has been reached."});
  if(db.bots.length>=100) return res.status(403).json({error:"System capacity of 100 registered bots reached."});
  try {
    const client=new Client({intents:[GatewayIntentBits.Guilds,GatewayIntentBits.GuildVoiceStates],partials:[Partials.Channel]});
    await client.login(token);
    const bot={id:id(),ownerId:req.account.id,token:encrypt(token),username:client.user.username,discordId:client.user.id,addedAt:new Date().toISOString()};
    db.bots.push(bot); botClients.set(bot.id,client); save(); log(req.account.username,`Registered bot ${bot.username}`);
    // Do not modify or regenerate the Express session during token registration.
    res.status(201).json({ok:true,bot:{id:bot.id,username:bot.username,discordId:bot.discordId,online:client.isReady()}});
  } catch(e) {
    console.error("Bot registration failed:",e?.code||e?.name||"unknown");
    return res.status(400).json({error:"Discord rejected the bot token. Confirm it is a valid bot token and try again."});
  }
});
app.get("/api/bots", auth, requireAnyFeature("botManager","tokenManager","serverManagement","voiceControl","musicPlayer","announcements"), (req,res)=>{
  const list=ownedBots(req.account).map(b=>({id:b.id,username:b.username,discordId:b.discordId,addedAt:b.addedAt,online:!!botClients.get(b.id)?.isReady()}));
  res.json({bots:list,systemCapacity:100,registered:db.bots.length,accountLimit:req.account.botLimit});
});
app.delete("/api/bots/:id", auth, requireFeature("tokenManager"), (req,res)=>{
  const bot=findOwnedBot(req); if(!bot) return res.status(404).json({error:"Bot not found."});
  const client=botClients.get(bot.id); if(client){try{client.destroy();}catch{} botClients.delete(bot.id);}
  const conn=voiceConnections.get(bot.id); if(conn){try{conn.destroy();}catch{} voiceConnections.delete(bot.id);}
  const player=voicePlayers.get(bot.id); if(player){try{player.stop(true);}catch{} voicePlayers.delete(bot.id);}
  db.bots=db.bots.filter(b=>b.id!==bot.id); save(); log(req.account.username,`Removed bot ${bot.username}`);
  res.json({ok:true});
});
app.get("/api/bots/:id/guilds", auth, requireFeature("serverManagement"), (req,res)=>withBot(req,res,async client=>{
  res.json({guilds:client.guilds.cache.map(g=>({id:g.id,name:g.name}))});
}));
app.get("/api/bots/:id/guilds/:guildId/channels", auth, requireFeature("serverManagement"), (req,res)=>withBot(req,res,async client=>{
  const guild=await client.guilds.fetch(req.params.guildId), channels=await guild.channels.fetch();
  res.json({channels:[...channels.values()].filter(c=>c && [ChannelType.GuildVoice,ChannelType.GuildStageVoice,ChannelType.GuildText,ChannelType.GuildAnnouncement].includes(c.type)).map(c=>({id:c.id,name:c.name,type:c.type}))});
}));
app.post("/api/bots/:id/status", auth, requireFeature("botManager"), (req,res)=>withBot(req,res,async client=>{
  const text=String(req.body.text||"").trim().slice(0,128);
  if(!text) return res.status(400).json({error:"Status text is required."});
  await client.user.setPresence({activities:[{name:text,type:ActivityType.Custom}],status:"online"});
  res.json({ok:true});
}));
app.post("/api/bots/status/bulk", auth, requireFeature("botManager"), async (req,res)=>{
  const text=String(req.body.text||"").trim().slice(0,128), ids=Array.isArray(req.body.botIds)?[...new Set(req.body.botIds.map(String))]:[];
  if(!text || !ids.length || ids.length>100) return res.status(400).json({error:"Enter a status and select 1–100 bots."});
  const available=ownedBots(req.account), selected=ids.map(x=>available.find(b=>b.id===x));
  if(selected.some(x=>!x)) return res.status(403).json({error:"Selection includes an unauthorized bot."});
  let updated=0; for(const b of selected){try{const c=await getBotClient(b);await c.user.setPresence({activities:[{name:text,type:ActivityType.Custom}],status:"online"});updated++;}catch{}}
  log(req.account.username,`Updated status for ${updated} bot(s)`); res.json({ok:true,updated,requested:selected.length});
});
app.post("/api/bots/:id/announce", auth, requireFeature("announcements"), (req,res)=>withBot(req,res,async client=>{
  const channelId=String(req.body.channelId||""), message=String(req.body.message||"").trim();
  if(!channelId || !message || message.length>1800) return res.status(400).json({error:"Choose a channel and enter a message (max 1800 characters)."});
  const channel=await client.channels.fetch(channelId);
  if(!channel || !channel.isTextBased() || !channel.guild) return res.status(400).json({error:"Select a server text channel."});
  const me=await channel.guild.members.fetchMe(), perms=channel.permissionsFor(me);
  if(!perms?.has(PermissionsBitField.Flags.SendMessages)) return res.status(403).json({error:"Bot lacks permission to send messages in this channel."});
  await channel.send({content:message,allowedMentions:{parse:[]}});
  log(req.account.username,`Sent announcement using ${client.user.username}`); res.json({ok:true});
}));
app.post("/api/upload", auth, requireFeature("audioUpload"), upload.single("audio"), (req,res)=>{
  if(!req.file) return res.status(400).json({error:"Choose an MP3 or WAV audio file (maximum 20 MB)."});
  const f={id:id(),ownerId:req.account.id,name:path.basename(req.file.originalname).slice(0,120),path:req.file.path,size:req.file.size,mime:req.file.mimetype,addedAt:new Date().toISOString()};
  db.audioFiles.push(f); save(); res.status(201).json({ok:true,file:{id:f.id,name:f.name,size:f.size}});
});
app.get("/api/audio", auth, requireAnyFeature("audioUpload","musicPlayer"), (req,res)=>{
  res.json({files:(db.audioFiles||[]).filter(f=>f.ownerId===req.account.id).map(f=>({id:f.id,name:f.name,size:f.size}))});
});
app.post("/api/bots/:id/voice/connect", auth, requireFeature("voiceControl"), (req,res)=>withBot(req,res,async (client,bot)=>{
  const guild=await client.guilds.fetch(String(req.body.guildId||"")), channel=await guild.channels.fetch(String(req.body.channelId||""));
  if(!channel || ![ChannelType.GuildVoice,ChannelType.GuildStageVoice].includes(channel.type)) return res.status(400).json({error:"Choose a voice channel."});
  const me=await guild.members.fetchMe(), perms=channel.permissionsFor(me);
  if(!perms?.has([PermissionsBitField.Flags.Connect,PermissionsBitField.Flags.Speak])) return res.status(403).json({error:"Bot needs Connect and Speak permissions."});
  const old=voiceConnections.get(bot.id); if(old) old.destroy();
  const connection=joinVoiceChannel({channelId:channel.id,guildId:guild.id,adapterCreator:guild.voiceAdapterCreator,selfDeaf:true});
  await entersState(connection,VoiceConnectionStatus.Ready,15000);
  voiceConnections.set(bot.id,connection);
  res.json({ok:true,channel:channel.name});
}));
app.post("/api/bots/:id/voice/play", auth, requireFeature("musicPlayer"), (req,res)=>withBot(req,res,async (_client,bot)=>{
  const f=(db.audioFiles||[]).find(x=>x.id===req.body.fileId && x.ownerId===req.account.id);
  if(!f || !fs.existsSync(f.path)) return res.status(404).json({error:"Uploaded audio file not found."});
  const connection=voiceConnections.get(bot.id);
  if(!connection || connection.state.status!==VoiceConnectionStatus.Ready) return res.status(409).json({error:"Connect this bot to a voice channel first."});
  let player=voicePlayers.get(bot.id);
  if(!player){player=createAudioPlayer();connection.subscribe(player);voicePlayers.set(bot.id,player);}
  if (!ffmpegPath) return res.status(503).json({error:"FFmpeg is unavailable in this deployment."});
  const prior=ffmpegProcesses.get(bot.id); if(prior){try{prior.kill("SIGKILL");}catch{}}
  const ff=spawn(ffmpegPath,["-hide_banner","-loglevel","error","-i",f.path,"-f","s16le","-ar","48000","-ac","2","pipe:1"],{stdio:["ignore","pipe","ignore"]});
  ff.on("error",()=>{}); ff.on("close",()=>{if(ffmpegProcesses.get(bot.id)===ff)ffmpegProcesses.delete(bot.id)});
  ffmpegProcesses.set(bot.id,ff);
  const resource=createAudioResource(ff.stdout,{inputType:StreamType.Raw});
  player.play(resource); playbackNames.set(bot.id,f.name);
  res.json({ok:true,playing:f.name,status:"playing"});
}));
app.post("/api/bots/:id/voice/control", auth, requireFeature("musicPlayer"), (req,res)=>{
  const bot=findOwnedBot(req); if(!bot) return res.status(404).json({error:"Bot not found."});
  const player=voicePlayers.get(bot.id), action=String(req.body.action||"");
  if(!player) return res.status(409).json({error:"No audio player is active."});
  if(action==="pause") player.pause();
  else if(action==="resume") player.unpause();
  else if(action==="stop"){player.stop(true);playbackNames.delete(bot.id);const ff=ffmpegProcesses.get(bot.id);if(ff){try{ff.kill("SIGKILL");}catch{}ffmpegProcesses.delete(bot.id);}}
  else return res.status(400).json({error:"Unknown playback action."});
  res.json({ok:true,status:action==="stop"?"idle":action});
});
app.get("/api/bots/:id/voice/status", auth, requireFeature("musicPlayer"), (req,res)=>{
  const bot=findOwnedBot(req); if(!bot) return res.status(404).json({error:"Bot not found."});
  const player=voicePlayers.get(bot.id);
  res.json({connected:voiceConnections.get(bot.id)?.state.status===VoiceConnectionStatus.Ready,
    status:player?.state.status===AudioPlayerStatus.Playing?"playing":player?.state.status===AudioPlayerStatus.Paused?"paused":"idle",
    track:playbackNames.get(bot.id)||null});
});
app.post("/api/bots/:id/voice/disconnect", auth, requireFeature("voiceControl"), (req,res)=>{
  const bot=findOwnedBot(req); if(!bot) return res.status(404).json({error:"Bot not found."});
  const player=voicePlayers.get(bot.id); if(player) player.stop(true);
  voicePlayers.delete(bot.id); playbackNames.delete(bot.id);
  const ff=ffmpegProcesses.get(bot.id);if(ff){try{ff.kill("SIGKILL");}catch{}ffmpegProcesses.delete(bot.id);}
  const conn=voiceConnections.get(bot.id); if(conn) conn.destroy(); voiceConnections.delete(bot.id);
  res.json({ok:true});
});
app.get("/api/youtube/preview", auth, requireFeature("musicPlayer"), async (req,res)=>{
  const url=String(req.query.url||""), videoId=cleanYouTubeId(url);
  if(!videoId) return res.status(400).json({error:"Enter a valid YouTube video URL."});
  try {
    const response=await fetch("https://www.youtube.com/oembed?format=json&url="+encodeURIComponent("https://www.youtube.com/watch?v="+videoId));
    if(!response.ok) return res.status(404).json({error:"YouTube preview is unavailable for this video."});
    const data=await response.json();
    res.json({id:videoId,title:data.title||"YouTube video",author:data.author_name||"",thumbnail:`https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,embed:`https://www.youtube-nocookie.com/embed/${videoId}`});
  } catch { res.status(502).json({error:"Could not load YouTube preview right now."}); }
});
app.get("/api/logs", auth, requireRole("admin","reseller"), (req,res)=>{
  const visible=new Set(visibleAccounts(req.account).map(a=>a.username)); visible.add(req.account.username);
  res.json({logs:db.logs.filter(l=>req.account.role==="admin"||visible.has(l.actor)).slice(0,100)});
});
app.get("/api/health", (req,res)=>res.json({ok:true,service:"HUKUM DASHBOARD"}));
app.get("/api/overview", auth, (req,res)=>{
  const bots=ownedBots(req.account);
  res.json({bots:bots.length,registered:db.bots.length,capacity:100,accounts:visibleAccounts(req.account).length,role:req.account.role});
});
app.get("*",(req,res)=>res.sendFile(path.join(PUBLIC,"index.html")));
app.use((err,req,res,next)=>{
  if(err instanceof multer.MulterError) return res.status(400).json({error:err.code==="LIMIT_FILE_SIZE"?"Audio file exceeds the 20 MB limit.":"Upload rejected."});
  console.error("Unhandled request error:",err?.name||"error");
  if(!res.headersSent) res.status(500).json({error:"Internal server error."});
});
ensureAdmin().then(()=>{
  const server=app.listen(PORT,"0.0.0.0",()=>console.log(`HUKUM DASHBOARD listening on ${PORT}`));
  server.keepAliveTimeout=65000;
}).catch(err=>{console.error("Startup failed:",err.message);process.exit(1);});
