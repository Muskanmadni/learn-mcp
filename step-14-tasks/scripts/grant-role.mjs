import { readFileSync, existsSync } from "node:fs";
import { Client } from "pg";
if (existsSync(".dev.vars")) for (const line of readFileSync(".dev.vars","utf8").split(/\r?\n/)) { const m=/^([A-Z0-9_]+)=(.*)$/.exec(line); if(m&&!process.env[m[1]]) process.env[m[1]]=m[2]; }
const c=new Client({connectionString:process.env.DATABASE_URL,ssl:{rejectUnauthorized:true}}); await c.connect();
const r=await c.query("SELECT rolname, rolbypassrls FROM pg_roles WHERE rolname IN ('neondb_owner','stockroom_connector')");
console.log(r.rows);
try { await c.query("GRANT stockroom_connector TO neondb_owner"); console.log("granted membership"); } catch(e){ console.log("grant failed:",e.message); }
await c.end();
