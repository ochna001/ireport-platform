import type Database from 'better-sqlite3';
import type { TeamChatMessage } from '../shared/incidentChat';
export const teamChatNetworkError = (error: unknown) => /fetch|network|offline|timeout|timed out|ECONN|ENOTFOUND|socket|503|504|Sign in to use team chat/i.test(error instanceof Error ? error.message : String(error));
type Request = { actorId: string; incidentId: string; clientMessageId: string; body: string };
export class TeamChatStore {
 constructor(private db: Pick<Database.Database,'exec'|'prepare'>) {
  db.exec(`CREATE TABLE IF NOT EXISTS team_chat_cache(actor TEXT,incident TEXT,messages TEXT NOT NULL,PRIMARY KEY(actor,incident));
   CREATE TABLE IF NOT EXISTS team_chat_outbox(actor TEXT,incident TEXT,client TEXT,payload TEXT NOT NULL,created_at TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'queued_locally',error TEXT,PRIMARY KEY(actor,incident,client));`);
 }
 queue(r: Request) {
  r={...r,body:r.body.trim()};if(!r.body||r.body.length>2000)throw new Error('Enter 1 to 2000 characters.');
  const payload=JSON.stringify(r);
  const old=this.db.prepare('SELECT payload FROM team_chat_outbox WHERE actor=? AND incident=? AND client=?').get(r.actorId,r.incidentId,r.clientMessageId) as {payload:string}|undefined;
  if(old&&old.payload!==payload)throw new Error('Message key already used.');
  this.db.prepare("INSERT INTO team_chat_outbox(actor,incident,client,payload,created_at) VALUES(?,?,?,?,?) ON CONFLICT(actor,incident,client) DO UPDATE SET state='queued_locally',error=NULL").run(r.actorId,r.incidentId,r.clientMessageId,payload,new Date().toISOString());
 }
 cache(actor:string,incident:string,messages:TeamChatMessage[]) {this.db.prepare('INSERT INTO team_chat_cache VALUES(?,?,?) ON CONFLICT(actor,incident) DO UPDATE SET messages=excluded.messages').run(actor,incident,JSON.stringify(messages));}
 discard(actor:string,incident:string){this.db.prepare('DELETE FROM team_chat_cache WHERE actor=? AND incident=?').run(actor,incident);}
 list(actor:string,incident:string):TeamChatMessage[] {
  const cached=this.db.prepare('SELECT messages FROM team_chat_cache WHERE actor=? AND incident=?').get(actor,incident) as {messages:string}|undefined;
  const rows:TeamChatMessage[]=cached?JSON.parse(cached.messages):[];
  const queued=this.db.prepare('SELECT * FROM team_chat_outbox WHERE actor=? AND incident=? ORDER BY created_at').all(actor,incident) as Array<{payload:string;created_at:string;state:'queued_locally'|'failed'}>;
  const ids=new Set(rows.map(r=>r.client_message_id));
  return [...rows,...queued.map(q=>{const r=JSON.parse(q.payload) as Request;return {id:`local:${r.clientMessageId}`,incident_id:incident,sender_id:actor,sender_name:'You',sender_role:'Dispatch',station_name:null,was_lead:false,body:r.body,created_at:q.created_at,delivery_state:q.state,client_message_id:r.clientMessageId} as TeamChatMessage}).filter(r=>!ids.has(r.client_message_id))];
 }
 async flush(actor:string,send:(r:Request)=>Promise<TeamChatMessage[]>) {
  const queued=this.db.prepare("SELECT payload FROM team_chat_outbox WHERE actor=? AND state='queued_locally' ORDER BY created_at").all(actor) as Array<{payload:string}>;
  for(const q of queued){const r=JSON.parse(q.payload) as Request;try{const messages=await send(r);this.cache(actor,r.incidentId,messages);this.db.prepare('DELETE FROM team_chat_outbox WHERE actor=? AND incident=? AND client=?').run(actor,r.incidentId,r.clientMessageId)}catch(e){const transient=teamChatNetworkError(e);this.db.prepare('UPDATE team_chat_outbox SET state=?,error=? WHERE actor=? AND incident=? AND client=?').run(transient?'queued_locally':'failed',e instanceof Error?e.message:String(e),actor,r.incidentId,r.clientMessageId);if(transient)break;}}
 }
 failure(r:Request){const row=this.db.prepare("SELECT error FROM team_chat_outbox WHERE actor=? AND incident=? AND client=? AND state='failed'").get(r.actorId,r.incidentId,r.clientMessageId) as {error:string}|undefined;return row?.error;}
}
