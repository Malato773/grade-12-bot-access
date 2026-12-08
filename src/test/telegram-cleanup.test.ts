import { beforeEach, afterEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ rows: new Map<string,string>(), deleted: [] as number[], fail: false }));
vi.mock("@/lib/portal.server", () => ({ getDb: async () => ({ from: () => {
  let prefix="", upper="", key="", deleting=false;
  const run = async () => { if (deleting) state.rows.delete(key); return {data:[...state.rows].filter(([k])=>k.startsWith(prefix)&&(!upper||k<upper)).map(([key,value])=>({key,value})).slice(0,20),error:null}; };
  const q = {select:()=>q,like:(_k:string,v:string)=>{prefix=v.replace(/%$/," ").trim();return q;},lt:(_k:string,v:string)=>{upper=v;return q;},order:()=>q,limit:run,delete:()=>{deleting=true;return q;},eq:(k:string,v:string)=>{if(k==="key")key=v;return q;},then:(resolve:(v:Awaited<ReturnType<typeof run>>)=>unknown)=>run().then(resolve)};return q;
}}),telegramCall:async (_method:string,body:Record<string,unknown>)=>{state.deleted.push(Number(body["message_id"]));return {ok:!state.fail,description:state.fail?"Missing permission":""};}}));
import {cleanupTemporaryNotices} from "@/lib/telegram-cleanup.server";
beforeEach(()=>{state.rows.clear();state.deleted.length=0;state.fail=false;vi.spyOn(Date,"now").mockReturnValue(1800000000000);});
afterEach(()=>vi.restoreAllMocks());
function put(id:number,due:number){const key=`telegram_notice:${due}:-100123:${id}`;state.rows.set(key,JSON.stringify({chat:-100123,message:id,due,expires:due+47*3600000}));return key;}
it("deletes notices due at 45 seconds without needing group activity",async()=>{const due=put(1,Date.now());put(2,Date.now()+1);await cleanupTemporaryNotices();expect(state.deleted).toEqual([1]);expect(state.rows.has(due)).toBe(false);expect(state.rows.size).toBe(1);});
it("retains failed deletions for the next cleanup",async()=>{const key=put(1,Date.now()-1000);state.fail=true;await cleanupTemporaryNotices();expect(state.rows.has(key)).toBe(true);state.fail=false;await cleanupTemporaryNotices();expect(state.rows.has(key)).toBe(false);});
it("does not delete private chat records or permanent announcements",async()=>{const key=put(1,Date.now());state.rows.set(key,JSON.stringify({chat:123,message:1,due:Date.now(),expires:Date.now()+1000}));state.rows.set("telegram_owner_console","{}");await cleanupTemporaryNotices();expect(state.deleted).toHaveLength(0);expect(state.rows.has("telegram_owner_console")).toBe(true);});