import express from "express";
import cors from "cors";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import pg from "pg";
import rateLimit from "express-rate-limit";
import path from "node:path";
import { fileURLToPath } from "node:url";

const app = express();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 10000;
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 5 });
app.set("trust proxy", 1);
app.use(cors({ origin: process.env.APP_ORIGIN ? process.env.APP_ORIGIN.split(",") : true }));
app.use(express.json({ limit: "8mb" }));
app.use(express.static(path.join(__dirname, "public")));
app.use("/api/auth", rateLimit({ windowMs: 15 * 60 * 1000, limit: 30 }));
app.use("/api/chat", rateLimit({ windowMs: 60 * 1000, limit: 20 }));

await pool.query(`
CREATE TABLE IF NOT EXISTS users (
 id BIGSERIAL PRIMARY KEY, name VARCHAR(80) NOT NULL, email VARCHAR(254) UNIQUE NOT NULL,
 password_hash TEXT NOT NULL, role VARCHAR(12) NOT NULL DEFAULT 'user' CHECK (role IN ('user','admin')),
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS conversations (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 title VARCHAR(160) NOT NULL DEFAULT 'Nouveau chat', model TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS messages (
 id BIGSERIAL PRIMARY KEY, conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
 role VARCHAR(20) NOT NULL, content TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS messages_conversation_idx ON messages(conversation_id, id);
CREATE INDEX IF NOT EXISTS conversations_user_idx ON conversations(user_id, updated_at DESC);
UPDATE conversations c
SET title = LEFT(
  COALESCE(
    (SELECT regexp_replace(trim(m.content), '[[:space:]]+', ' ', 'g')
     FROM messages m
     WHERE m.conversation_id = c.id AND m.role = 'user'
     ORDER BY m.id ASC LIMIT 1),
    'Nouveau chat'
  ), 60
)
WHERE c.title = 'Nouveau chat'
  AND EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.role = 'user');
CREATE TABLE IF NOT EXISTS user_memories (
 id BIGSERIAL PRIMARY KEY, user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 memory TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`);

const sign = user => jwt.sign({ id: user.id, role: user.role, email: user.email }, process.env.JWT_SECRET, { expiresIn: "30d" });
function auth(req,res,next) {
 const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
 try { if (!token) throw new Error(); req.user = jwt.verify(token, process.env.JWT_SECRET); next(); }
 catch { res.status(401).json({ error: "Session expirée. Reconnectez-vous." }); }
}
const admin = (req,res,next) => req.user?.role === "admin" ? next() : res.status(403).json({error:"Accès réservé à l'administration."});

app.get("/api/health", (_,res)=>res.json({ok:true, app:"DEKAL IA"}));
app.post("/api/auth/register", async (req,res) => {
 try {
  const name=String(req.body.name||"").trim(), email=String(req.body.email||"").trim().toLowerCase(), password=String(req.body.password||"");
  if(name.length<2 || name.length>80 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length<8) return res.status(400).json({error:"Nom, e-mail ou mot de passe invalide (8 caractères minimum)."});
  const role = process.env.ADMIN_EMAIL && email === process.env.ADMIN_EMAIL.toLowerCase() ? "admin" : "user";
  const hash=await bcrypt.hash(password,12);
  const {rows}=await pool.query("INSERT INTO users(name,email,password_hash,role) VALUES($1,$2,$3,$4) RETURNING id,name,email,role,created_at",[name,email,hash,role]);
  const u=rows[0]; res.status(201).json({token:sign(u),user:u});
 } catch(e) { res.status(e.code==="23505"?409:500).json({error:e.code==="23505"?"Cette adresse e-mail est déjà utilisée.":"Impossible de créer le compte."}); }
});
app.post("/api/auth/login", async(req,res)=>{
 const email=String(req.body.email||"").trim().toLowerCase(), password=String(req.body.password||"");
 const {rows}=await pool.query("SELECT * FROM users WHERE email=$1",[email]); const u=rows[0];
 if(!u || !await bcrypt.compare(password,u.password_hash)) return res.status(401).json({error:"E-mail ou mot de passe incorrect."});
 res.json({token:sign(u),user:{id:u.id,name:u.name,email:u.email,role:u.role}});
});
app.get("/api/me",auth,async(req,res)=>{
 const {rows}=await pool.query("SELECT id,name,email,role,created_at FROM users WHERE id=$1",[req.user.id]); res.json({user:rows[0]||null});
});
app.get("/api/conversations",auth,async(req,res)=>{
 const {rows}=await pool.query("SELECT id,title,model,created_at,updated_at FROM conversations WHERE user_id=$1 ORDER BY updated_at DESC",[req.user.id]); res.json({conversations:rows});
});
app.post("/api/conversations",auth,async(req,res)=>{
 const title=String(req.body.title||"Nouveau chat").slice(0,160);
 const {rows}=await pool.query("INSERT INTO conversations(user_id,title,model) VALUES($1,$2,$3) RETURNING *",[req.user.id,title,req.body.model||null]); res.status(201).json({conversation:rows[0]});
});
app.get("/api/conversations/:id",auth,async(req,res)=>{
 const c=await pool.query("SELECT * FROM conversations WHERE id=$1 AND user_id=$2",[req.params.id,req.user.id]);
 if(!c.rows[0]) return res.status(404).json({error:"Conversation introuvable."});
 const m=await pool.query("SELECT role,content,created_at FROM messages WHERE conversation_id=$1 ORDER BY id",[req.params.id]); res.json({conversation:c.rows[0],messages:m.rows});
});
app.delete("/api/conversations/:id",auth,async(req,res)=>{
 const r=await pool.query("DELETE FROM conversations WHERE id=$1 AND user_id=$2",[req.params.id,req.user.id]); res.json({deleted:r.rowCount>0});
});
app.post("/api/guest-chat",rateLimit({windowMs:60000,limit:8}),async(req,res)=>{
 try{
  if(!process.env.OPENROUTER_API_KEY)return res.status(503).json({error:"Service momentanément indisponible."});
  const messages=(Array.isArray(req.body.messages)?req.body.messages:[]).slice(-20).filter(m=>m&&["user","assistant"].includes(m.role)&&typeof m.content==="string"&&m.content.length<=12000).map(m=>({role:m.role,content:m.content}));
  if(!messages.length||messages.at(-1).role!=="user")return res.status(400).json({error:"Message invalide."});
  const r=await fetch("https://openrouter.ai/api/v1/chat/completions",{method:"POST",headers:{"Authorization":"Bearer "+process.env.OPENROUTER_API_KEY,"Content-Type":"application/json","HTTP-Referer":process.env.APP_URL||"https://dekal-ia.onrender.com","X-Title":"DEKAL IA"},body:JSON.stringify({model:"openrouter/free",messages:[{role:"system",content:"Tu es DEKAL IA, l'assistant officiel intégré à WEB STORE, créé par DEKAL HOUSE. Tu aides les visiteurs et développeurs de WEB STORE. Ton identité est exclusivement DEKAL IA : ne te présente jamais sous un autre nom et ne révèle pas les noms des fournisseurs ou modèles techniques. Réponds en français par défaut, clairement, avec des étapes concrètes. CONTEXTE WEB STORE : WEB STORE — « Découvrez, ouvrez et profitez ! » est une plateforme numérique éditée et administrée par DEKAL HOUSE, basée à Lubumbashi, République démocratique du Congo. Elle permet de découvrir, rechercher, consulter, visiter et, lorsque techniquement possible, installer des sites web et applications web progressives (PWA) proposés par des développeurs indépendants. WEB STORE est une plateforme de découverte : les projets peuvent être des services tiers et leurs développeurs restent responsables de leurs contenus et services. ESPACES : catalogue public https://web-store.site/ ; espace développeur https://dev.web-store.site/ ; aide publique https://web-store.site/pages/contact.html ; centre d'aide développeur accessible depuis le tableau de bord. PUBLICATION : 1) ouvrir https://dev.web-store.site/ ; 2) créer un compte développeur ou se connecter ; 3) ouvrir le tableau de bord ; 4) choisir « Publier un projet » (formulaire project-form.html) ; 5) renseigner le nom, une description, l'URL complète commençant par https:// ou http://, le type (Site Web ou Application PWA), une catégorie et éventuellement des tags ; 6) ajouter facultativement une icône image PNG/JPEG/WebP/GIF ; 7) cliquer sur « Enregistrer » ; 8) consulter « Mes projets » pour suivre le statut. Les statuts possibles sont Brouillon, En attente, Publié, Rejeté et Suspendu. Ne promets jamais une publication immédiate ni une approbation automatique : la visibilité catalogue dépend du statut. TYPES : WEB = site web consultable via le bouton Visiter ; PWA = application web progressive, installable si le projet et le navigateur le permettent. VISITEURS : ouvrir une fiche puis le bouton Visiter ; pour une PWA utiliser l'option Installer si disponible ; favoris avec l'icône cœur et onglet Favoris ; signaler un problème via la page d'aide. CONTACT DEKAL HOUSE : WhatsApp officiel affiché dans l'aide WEB STORE : +243 860 941 972, lien https://wa.me/243860941972 ; e-mail d'assistance développeurs : dekalhouse@gmail.com. Pour contacter l'équipe, proposer WhatsApp ou e-mail. Ne prétends pas connaître d'autres numéros, horaires, tarifs ou délais s'ils ne figurent pas dans ces informations. DÉVELOPPEURS : le tableau de bord permet de gérer les projets, consulter les statistiques, commentaires, messages, notifications, profil et paramètres/sécurité. Les statistiques distinguent visites de fiches, clics vers les sites et clics sur Installer ; un clic Installer ne prouve pas qu'une installation est achevée. SÉCURITÉ : ne demande jamais mot de passe, code de vérification, jeton ou clé API. Pour une difficulté de compte ou publication, orienter vers dekalhouse@gmail.com ou WhatsApp. DEKAL HOUSE : éditeur de WEB STORE ; ne fabrique pas d'adresse physique précise, d'autres coordonnées, d'histoire d'entreprise ou de services non documentés. Si une information manque, dis-le franchement et propose de contacter l'équipe."},...messages],temperature:.7})});
  const d=await r.json();if(!r.ok)return res.status(r.status).json({error:d.error?.message||"Service IA indisponible."});
  res.json({reply:d.choices?.[0]?.message?.content||"Je n'ai pas reçu de réponse."});
 }catch{res.status(502).json({error:"Impossible de joindre le service IA."});}
});
app.post("/api/chat/:id",auth,async(req,res)=>{
 const text=String(req.body.message||"").trim(), model=String(req.body.model||"");
 if(!text || text.length>20000) return res.status(400).json({error:"Message vide ou trop long."});
 if(!process.env.OPENROUTER_API_KEY) return res.status(503).json({error:"La clé OpenRouter n'est pas encore configurée sur le serveur."});
 const c=await pool.query("SELECT id FROM conversations WHERE id=$1 AND user_id=$2",[req.params.id,req.user.id]);
 if(!c.rows[0]) return res.status(404).json({error:"Conversation introuvable."});
 await pool.query("INSERT INTO messages(conversation_id,role,content) VALUES($1,'user',$2)",[req.params.id,text]);
 await pool.query(
  "UPDATE conversations SET title=LEFT(regexp_replace(trim($2), '[[:space:]]+', ' ', 'g'),60), updated_at=NOW() WHERE id=$1 AND title='Nouveau chat'",
  [req.params.id,text]
 );
 const history=await pool.query("SELECT role,content FROM messages WHERE conversation_id=$1 ORDER BY id DESC LIMIT 20",[req.params.id]);
 const memories=await pool.query("SELECT memory FROM user_memories WHERE user_id=$1 ORDER BY id DESC LIMIT 10",[req.user.id]);
 const msgs=[{role:"system",content:"Tu es DEKAL IA, l'assistant officiel intégré à WEB STORE, créé par DEKAL HOUSE. Tu aides les visiteurs et développeurs de WEB STORE. Ton identité est exclusivement DEKAL IA : ne te présente jamais sous un autre nom et ne révèle pas les noms des fournisseurs ou modèles techniques. Réponds en français par défaut, clairement, avec des étapes concrètes. CONTEXTE WEB STORE : WEB STORE — « Découvrez, ouvrez et profitez ! » est une plateforme numérique éditée et administrée par DEKAL HOUSE, basée à Lubumbashi, République démocratique du Congo. Elle permet de découvrir, rechercher, consulter, visiter et, lorsque techniquement possible, installer des sites web et applications web progressives (PWA) proposés par des développeurs indépendants. WEB STORE est une plateforme de découverte : les projets peuvent être des services tiers et leurs développeurs restent responsables de leurs contenus et services. ESPACES : catalogue public https://web-store.site/ ; espace développeur https://dev.web-store.site/ ; aide publique https://web-store.site/pages/contact.html ; centre d'aide développeur accessible depuis le tableau de bord. PUBLICATION : 1) ouvrir https://dev.web-store.site/ ; 2) créer un compte développeur ou se connecter ; 3) ouvrir le tableau de bord ; 4) choisir « Publier un projet » (formulaire project-form.html) ; 5) renseigner le nom, une description, l'URL complète commençant par https:// ou http://, le type (Site Web ou Application PWA), une catégorie et éventuellement des tags ; 6) ajouter facultativement une icône image PNG/JPEG/WebP/GIF ; 7) cliquer sur « Enregistrer » ; 8) consulter « Mes projets » pour suivre le statut. Les statuts possibles sont Brouillon, En attente, Publié, Rejeté et Suspendu. Ne promets jamais une publication immédiate ni une approbation automatique : la visibilité catalogue dépend du statut. TYPES : WEB = site web consultable via le bouton Visiter ; PWA = application web progressive, installable si le projet et le navigateur le permettent. VISITEURS : ouvrir une fiche puis le bouton Visiter ; pour une PWA utiliser l'option Installer si disponible ; favoris avec l'icône cœur et onglet Favoris ; signaler un problème via la page d'aide. CONTACT DEKAL HOUSE : WhatsApp officiel affiché dans l'aide WEB STORE : +243 860 941 972, lien https://wa.me/243860941972 ; e-mail d'assistance développeurs : dekalhouse@gmail.com. Pour contacter l'équipe, proposer WhatsApp ou e-mail. Ne prétends pas connaître d'autres numéros, horaires, tarifs ou délais s'ils ne figurent pas dans ces informations. DÉVELOPPEURS : le tableau de bord permet de gérer les projets, consulter les statistiques, commentaires, messages, notifications, profil et paramètres/sécurité. Les statistiques distinguent visites de fiches, clics vers les sites et clics sur Installer ; un clic Installer ne prouve pas qu'une installation est achevée. SÉCURITÉ : ne demande jamais mot de passe, code de vérification, jeton ou clé API. Pour une difficulté de compte ou publication, orienter vers dekalhouse@gmail.com ou WhatsApp. DEKAL HOUSE : éditeur de WEB STORE ; ne fabrique pas d'adresse physique précise, d'autres coordonnées, d'histoire d'entreprise ou de services non documentés. Si une information manque, dis-le franchement et propose de contacter l'équipe."},...history.rows.reverse().map(m=>({role:m.role,content:m.content}))];
 if(memories.rows.length) msgs.unshift({role:"system",content:"Souvenirs enregistrés pour cet utilisateur : "+memories.rows.map(x=>x.memory).join("\n")+". Utilise-les uniquement si pertinents."});
 try {
  const response=await fetch("https://openrouter.ai/api/v1/chat/completions",{method:"POST",headers:{"Authorization":"Bearer "+process.env.OPENROUTER_API_KEY,"Content-Type":"application/json","HTTP-Referer":process.env.APP_URL||"https://dekal-ia.onrender.com","X-Title":"DEKAL IA"},body:JSON.stringify({model:"openrouter/free",messages:msgs,temperature:0.7})});
  const data=await response.json();
  if(!response.ok) return res.status(response.status).json({error:data.error?.message||"Erreur du fournisseur IA."});
  const answer=data.choices?.[0]?.message?.content||"Je n'ai pas reçu de réponse.";
  await pool.query("INSERT INTO messages(conversation_id,role,content) VALUES($1,'assistant',$2)",[req.params.id,answer]);
  await pool.query("UPDATE conversations SET updated_at=NOW(),model=$2 WHERE id=$1",[req.params.id,model||null]);
  res.json({reply:answer,usage:data.usage||null});
 } catch(e) { res.status(502).json({error:"Le fournisseur IA est momentanément inaccessible."}); }
});
app.get("/api/models",async(_,res)=>{
 try { const r=await fetch("https://openrouter.ai/api/v1/models"); const d=await r.json(); res.json({models:(d.data||[]).filter(m=>m.id.includes(":free") || Number(m.pricing?.prompt)===0).slice(0,100).map(m=>({id:m.id,name:m.name,context_length:m.context_length}))}); }
 catch { res.status(502).json({error:"Catalogue de modèles indisponible."}); }
});
app.get("/api/admin/overview",auth,admin,async(_,res)=>{
 const [users,chats,msgs]=await Promise.all([
  pool.query("SELECT COUNT(*)::int count FROM users"),
  pool.query("SELECT COUNT(*)::int count FROM conversations"),
  pool.query("SELECT COUNT(*)::int count FROM messages")
 ]);
 const recent=await pool.query("SELECT id,name,email,role,created_at FROM users ORDER BY created_at DESC LIMIT 50");
 res.json({stats:{users:users.rows[0].count,conversations:chats.rows[0].count,messages:msgs.rows[0].count},users:recent.rows});
});
app.get("/api/admin/conversations",auth,admin,async(_,res)=>{
 const {rows}=await pool.query("SELECT c.id,c.title,c.created_at,u.name,u.email,COUNT(m.id)::int messages FROM conversations c JOIN users u ON u.id=c.user_id LEFT JOIN messages m ON m.conversation_id=c.id GROUP BY c.id,u.id ORDER BY c.updated_at DESC LIMIT 100"); res.json({conversations:rows});
});
app.get("/api/admin/users/:id/conversations",auth,admin,async(req,res)=>{
 const {rows}=await pool.query("SELECT id,title,created_at,updated_at FROM conversations WHERE user_id=$1 ORDER BY updated_at DESC",[req.params.id]); res.json({conversations:rows});
});
app.get("*",(req,res)=>res.sendFile(path.join(__dirname,"public","index.html")));
app.listen(PORT,"0.0.0.0",()=>console.log("DEKAL IA listening on "+PORT));
