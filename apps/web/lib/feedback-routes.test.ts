import { beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
const mocks=vi.hoisted(()=>({ session:vi.fn(),list:vi.fn(),remove:vi.fn(),submit:vi.fn(),answer:vi.fn(),notified:vi.fn(),mine:vi.fn(),reply:vi.fn(),mail:vi.fn() }));
vi.mock("@/lib/auth",()=>({auth:{api:{getSession:mocks.session}}}));
vi.mock("@/lib/admin/collection-origin",()=>import("./admin/collection-origin"));
vi.mock("@/lib/feedback-shared",()=>import("./feedback-shared"));
vi.mock("@/lib/feedback-http",()=>import("./feedback-http"));
vi.mock("@/lib/feedback",async()=>({...await import("./feedback"),feedbackStore:()=>mocks}));
vi.mock("@/lib/feedback-notice",()=>import("./feedback-notice"));
vi.mock("@/lib/mail",()=>({sendPlainMail:mocks.mail}));
import { GET,DELETE,PATCH } from "../app/api/admin/feedback/route";
import { POST as MINE } from "../app/api/feedback/mine/route";
import { POST as REPLY } from "../app/api/feedback/reply/route";
import { FeedbackLimitError, FeedbackReasonError, FeedbackThreadFullError } from "./feedback";
import { POST } from "../app/api/feedback/route";
beforeEach(()=>{vi.clearAllMocks();mocks.session.mockResolvedValue(null)});
const req=(method:string,origin="http://localhost",query="")=>new Request(`http://localhost/api/admin/feedback${query}`,{method,headers:{origin}});
describe("feedback API access",()=>{
  it.each([null,{user:{id:"watchdog",role:"watchdog"}}])("denies reads and deletion for non-admin sessions %j",async(session)=>{
    mocks.session.mockResolvedValue(session);
    expect((await GET(req("GET"))).status).toBe(403);expect((await DELETE(req("DELETE","http://localhost",`?id=${randomUUID()}`))).status).toBe(403);
    expect(mocks.list).not.toHaveBeenCalled();expect(mocks.remove).not.toHaveBeenCalled();
  });
  it("allows admins, rejects cross-origin deletion and validates identifiers",async()=>{
    mocks.session.mockResolvedValue({user:{id:"admin",role:"admin"}});mocks.list.mockResolvedValue({items:[],total:0,page:1,pages:1});
    const response=await GET(req("GET"));expect(response.status).toBe(200);expect(response.headers.get("cache-control")).toContain("no-store");
    expect((await GET(req("GET","http://localhost","?page=0"))).status).toBe(400);
    expect((await DELETE(req("DELETE","https://evil.invalid",`?id=${randomUUID()}`))).status).toBe(403);
    expect((await DELETE(req("DELETE","http://localhost","?id=bad"))).status).toBe(400);
    const id=randomUUID();expect((await DELETE(req("DELETE","http://localhost",`?id=${id}`))).status).toBe(200);expect(mocks.remove).toHaveBeenCalledWith(id);
  });
  it("accepts anonymous submissions without looking up an account",async()=>{
    vi.stubEnv("BETTER_AUTH_SECRET","fixture-secret");
    try {
      const response=await POST(new Request("http://localhost/api/feedback",{method:"POST",headers:{origin:"http://localhost","content-type":"application/json"},body:JSON.stringify({id:randomUUID(),category:"bug",message:"Tabelul se încarcă fără să apară rezultatele.",sourcePath:"/intreaba"})}));
      expect(response.status).toBe(201);expect(mocks.session).not.toHaveBeenCalled();expect(mocks.submit).toHaveBeenCalledTimes(1);
      // No account: the ticket is known by its key alone.
      expect(mocks.submit.mock.calls[0]![2]).toBeNull();
    } finally { vi.unstubAllEnvs(); }
  });
  it("rejects foreign submissions before touching the store",async()=>{
    expect((await POST(req("POST","https://evil.invalid"))).status).toBe(403);expect(mocks.submit).not.toHaveBeenCalled();
  });
  const KEY="AbCdEfGhIjKlMnOpQrStUvWxYz012-_9", COOKIE="better-auth.session_token=fixture.signature";
  const json=(url:string,method:string,body:unknown,extra:Record<string,string>={})=>new Request(`http://localhost${url}`,{method,headers:{origin:"http://localhost","content-type":"application/json",...extra},body:JSON.stringify(body)});
  it("ties a signed-in author's ticket to the account, and keeps the key and the address",async()=>{
    vi.stubEnv("BETTER_AUTH_SECRET","fixture-secret");mocks.session.mockResolvedValue({user:{id:"reader-1",role:"watchdog"}});
    try {
      const response=await POST(json("/api/feedback","POST",{id:randomUUID(),category:"data",message:"Valoarea afișată pare diferită de sursă.",sourcePath:"/intreaba",key:KEY,email:"cititor@example.ro"},{cookie:COOKIE}));
      expect(response.status).toBe(201);expect(await response.json()).toEqual({ok:true});
      expect(mocks.submit.mock.calls[0]![0]).toMatchObject({key:KEY,email:"cititor@example.ro",about:null});expect(mocks.submit.mock.calls[0]![2]).toBe("reader-1");
      // „Scrie din nou despre asta”: the earlier message and the key that proves it reach the store.
      const earlier=randomUUID();
      await POST(json("/api/feedback","POST",{id:randomUUID(),category:"data",message:"Tot nu apare în lista firmei, am verificat azi.",sourcePath:"/mesaje",key:KEY,about:earlier,aboutKey:KEY}));
      expect(mocks.submit.mock.calls[1]![0]).toMatchObject({about:{id:earlier,key:KEY}});
    } finally { vi.unstubAllEnvs(); }
  });
  it("gives an author only what the keys and the account lead to, from this site only",async()=>{
    const id=randomUUID();mocks.mine.mockResolvedValue([{id}]);
    expect((await MINE(json("/api/feedback/mine","POST",{tickets:[{id,key:KEY}]},{origin:"https://evil.invalid"}))).status).toBe(403);
    expect((await MINE(json("/api/feedback/mine","POST",{tickets:[{id,key:"short"}]}))).status).toBe(400);
    expect(mocks.mine).not.toHaveBeenCalled();
    const anonymous=await MINE(json("/api/feedback/mine","POST",{tickets:[{id,key:KEY}]}));
    expect(anonymous.status).toBe(200);expect(await anonymous.json()).toEqual({items:[{id}],account:false});
    expect(anonymous.headers.get("cache-control")).toContain("no-store");
    expect(mocks.mine).toHaveBeenLastCalledWith([{id,key:KEY}],null);expect(mocks.session).not.toHaveBeenCalled();
    mocks.session.mockResolvedValue({user:{id:"reader-1"}});
    expect(await (await MINE(json("/api/feedback/mine","POST",{tickets:[]},{cookie:COOKIE}))).json()).toMatchObject({account:true});
    expect(mocks.mine).toHaveBeenLastCalledWith([],"reader-1");
  });
  it("lets only an administrator answer, from this site, and sends the notice the author asked for",async()=>{
    const id=randomUUID(), entry={id,status:"resolved",thread:[{by:"admin",text:"Am corectat.",at:"2026-12-06T08:00:00.000Z"}],wantsEmail:true,mailPending:true};
    const due={id,email:"cititor@example.ro",key:KEY,status:"resolved",reply:"Am corectat.",createdAt:"2026-12-05T04:45:00.000Z",stamp:"2026-12-06T08:00:00.000Z"};
    const answer=(extra:Record<string,string>={})=>PATCH(json("/api/admin/feedback","PATCH",{id,status:"resolved",reply:"Am corectat."},extra));
    expect((await answer()).status).toBe(403);
    mocks.session.mockResolvedValue({user:{id:"watchdog",role:"watchdog"}});expect((await answer()).status).toBe(403);
    mocks.session.mockResolvedValue({user:{id:"admin",role:"admin"}});
    expect((await answer({origin:"https://evil.invalid"})).status).toBe(403);
    expect((await PATCH(json("/api/admin/feedback","PATCH",{id,status:"done"}))).status).toBe(400);
    // A refusal without a reason, in a conversation that has none yet, is not saved: the store says so.
    mocks.answer.mockRejectedValueOnce(new FeedbackReasonError());
    const refused=await PATCH(json("/api/admin/feedback","PATCH",{id,status:"declined",reply:""}));
    expect(refused.status).toBe(400);expect(await refused.json()).toEqual({error:"Scrie motivul: autorul îl citește."});
    expect(mocks.answer).toHaveBeenLastCalledWith({id,status:"declined",reply:null});
    mocks.answer.mockResolvedValue(null);expect((await answer()).status).toBe(404);
    vi.stubEnv("BETTER_AUTH_URL","https://cinecastiga.ro");
    try {
      // Nobody asked for a notice: nothing is sent.
      mocks.answer.mockResolvedValue({entry:{...entry,wantsEmail:false,mailPending:false},due:null});
      expect(await (await answer()).json()).toMatchObject({ok:true,mail:"none"});expect(mocks.mail).not.toHaveBeenCalled();
      // The notice leaves: it is marked, and the page is told the address is gone with the closed ticket.
      mocks.answer.mockResolvedValue({entry,due});mocks.mail.mockResolvedValue(true);
      expect(await (await answer()).json()).toEqual({ok:true,mail:"sent",entry:{...entry,wantsEmail:false,mailPending:false}});
      expect(mocks.mail).toHaveBeenCalledWith("cititor@example.ro",expect.any(String),expect.stringContaining(`https://cinecastiga.ro/mesaje#${id}.${KEY}`));
      expect(mocks.notified).toHaveBeenCalledWith(due);
      // The notice does not leave: the answer is saved all the same, nothing is marked, the address stays for another try.
      mocks.notified.mockClear();mocks.mail.mockRejectedValue(new Error("smtp"));
      expect(await (await answer()).json()).toEqual({ok:true,mail:"failed",entry});expect(mocks.notified).not.toHaveBeenCalled();
    } finally { vi.unstubAllEnvs(); }
  });
  it("takes the author's answer from this site only, with the ticket's key or the account, and says why it could not",async()=>{
    const id=randomUUID(), answer=(body:unknown,extra:Record<string,string>={})=>REPLY(json("/api/feedback/reply","POST",body,extra));
    vi.stubEnv("BETTER_AUTH_SECRET","test-secret");
    try {
      expect((await answer({id,key:KEY,message:"Da, la lotul 2."},{origin:"https://evil.invalid"})).status).toBe(403);
      expect((await answer({id,key:KEY,message:" "})).status).toBe(400);expect(mocks.reply).not.toHaveBeenCalled();
      // By the key alone: no account is looked up without a session cookie.
      mocks.reply.mockResolvedValue(true);
      expect((await answer({id,key:KEY,message:"Da, la lotul 2."})).status).toBe(201);
      expect(mocks.reply).toHaveBeenLastCalledWith({id,key:KEY,message:"Da, la lotul 2."},expect.stringMatching(/^[0-9a-f]{64}$/),null);expect(mocks.session).not.toHaveBeenCalled();
      // By the account, with no key at hand.
      mocks.session.mockResolvedValue({user:{id:"reader-1"}});
      expect((await answer({id,message:"Mulțumesc."},{cookie:COOKIE})).status).toBe(201);
      expect(mocks.reply).toHaveBeenLastCalledWith({id,key:null,message:"Mulțumesc."},expect.any(String),"reader-1");
      // Not this sender's ticket, too many messages, a conversation at its bound, a store that fails.
      mocks.reply.mockResolvedValue(false);expect((await answer({id,key:KEY,message:"Mulțumesc."})).status).toBe(404);
      mocks.reply.mockRejectedValue(new FeedbackLimitError());
      const limited=await answer({id,key:KEY,message:"Mulțumesc."});expect(limited.status).toBe(429);expect(limited.headers.get("retry-after")).toBe("600");
      mocks.reply.mockRejectedValue(new FeedbackThreadFullError());expect((await answer({id,key:KEY,message:"Mulțumesc."})).status).toBe(409);
      mocks.reply.mockRejectedValue(new Error("db"));expect((await answer({id,key:KEY,message:"Mulțumesc."})).status).toBe(503);
    } finally { vi.unstubAllEnvs(); }
  });
});
