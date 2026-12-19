import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createDb } from "@seap/db";
import { feedbackStore, FeedbackConflictError, FeedbackLimitError, FeedbackReasonError, FeedbackThreadFullError } from "./feedback";
import { MAX_AUTHOR_REPLIES } from "./feedback-shared";
import type { FeedbackInput } from "./feedback-shared";
const url=process.env.TEST_DATABASE_URL;
if(url && !/^seap_test_feedback_[a-z0-9_]+$/.test(new URL(url).pathname.slice(1))) throw new Error("Feedback tests require an isolated seap_test_feedback_* database");
const connection=url ? createDb(url) : null;
afterAll(async()=>{await connection?.sql.end()});
const input=():FeedbackInput=>({id:randomUUID(),category:"data",message:"Diferență de valoare între tabel și sursă.",sourcePath:"/contracte/123",key:null,email:null,about:null});
describe.runIf(!!connection)("anonymous feedback persistence",()=>{
  beforeEach(async()=>{await connection!.sql`truncate app.feedback_messages,app.feedback,app.feedback_limits`});
  it("stores only report fields, deduplicates retries and rejects changed retry content",async()=>{
    const store=feedbackStore(connection!.sql), report=input();
    await Promise.all([store.submit(report,"one"),store.submit(report,"one")]);
    expect((await store.list(1)).total).toBe(1);
    const [row]=await connection!.sql`select * from app.feedback`;
    // Nothing about the sender unless the sender gave it: no key, no account, no address; a new, untouched ticket.
    expect(row).toMatchObject({access_key:null,user_id:null,notify_email:null,status:"new",reply:null,updated_at:null,notified_at:null});
    expect(row!.about_id).toBeNull();
    expect(Object.keys(row!).sort()).toEqual(["about_id","access_key","author_at","category","created_at","id","message","notified_at","notify_email","reply","source_path","status","updated_at","user_id"]);
    await expect(store.submit({...report,message:"Different message with the same identifier."},"one")).rejects.toBeInstanceOf(FeedbackConflictError);
  });
  it("enforces client limits atomically across concurrent requests",async()=>{
    const store=feedbackStore(connection!.sql);
    const results=await Promise.allSettled(Array.from({length:8},()=>store.submit(input(),"same-client")));
    expect(results.filter(x=>x.status==="fulfilled")).toHaveLength(5);
    expect((await store.list(1)).total).toBe(5);
    await expect(store.submit(input(),"same-client")).rejects.toBeInstanceOf(FeedbackLimitError);
  });
  it("reopens expired buckets and keeps a global ceiling",async()=>{
    const q=connection!.sql,store=feedbackStore(q);
    await q`insert into app.feedback_limits(key,count,expires_at) values ('client:expired',5,now()-interval '1 minute'),('global',100,now()+interval '1 hour')`;
    await expect(store.submit(input(),"expired")).rejects.toBeInstanceOf(FeedbackLimitError);
    await q`update app.feedback_limits set expires_at=now()-interval '1 minute'`;
    await store.submit(input(),"expired");
    expect((await store.list(1)).total).toBe(1);
  });
  it("paginates at ten, deletes permanently and clamps the last page after deletion",async()=>{
    const store=feedbackStore(connection!.sql);
    for(let i=0;i<11;i++) await store.submit(input(),`client-${i}`);
    const first=await store.list(1),last=await store.list(2);
    expect(first.items).toHaveLength(10);expect(last.items).toHaveLength(1);
    await store.remove(last.items[0]!.id);await store.remove(last.items[0]!.id);
    expect(await store.list(2)).toMatchObject({total:10,page:1,pages:1});
    expect((await store.list(1)).items.map(x=>x.id)).not.toContain(last.items[0]!.id);
  });
  const KEY=(n:number)=>`AbCdEfGhIjKlMnOpQrStUvWxYz0${String(n).padStart(2,"0")}-_9`;
  it("shows a ticket only to the holder of its key or to its account",async()=>{
    const q=connection!.sql,store=feedbackStore(q),user=`feedback-test-${randomUUID()}`;
    await q`insert into auth.users(id,name,email) values (${user},'Cititor de proba',${`${user}@example.invalid`})`;
    try {
      const byKey={...input(),key:KEY(1)},byAccount={...input(),key:KEY(2)},other={...input(),key:KEY(3)};
      await store.submit(byKey,"a");await store.submit(byAccount,"b",user);await store.submit(other,"c");
      expect(await store.mine([],null)).toEqual([]);
      expect((await store.mine([{id:byKey.id,key:KEY(1)}],null)).map(t=>[t.id,t.by])).toEqual([[byKey.id,"browser"]]);
      // A right identifier with another ticket's key leads nowhere.
      expect(await store.mine([{id:byKey.id,key:KEY(3)}],null)).toEqual([]);
      expect((await store.mine([],user)).map(t=>[t.id,t.by])).toEqual([[byAccount.id,"account"]]);
      expect((await store.mine([{id:byKey.id,key:KEY(1)},{id:byAccount.id,key:KEY(2)}],user)).map(t=>t.by).sort()).toEqual(["account","browser"]);
      // The administrator's list names the account, never an address.
      const listed=(await store.list(1)).items.find(x=>x.id===byAccount.id)!;
      expect(listed).toMatchObject({account:"Cititor de proba",reachable:true,wantsEmail:false});
      expect(JSON.stringify(await store.list(1))).not.toContain("example.invalid");
      // The same form sent again with another key is not the same message.
      await expect(store.submit({...byKey,key:KEY(4)},"a")).rejects.toBeInstanceOf(FeedbackConflictError);
      // Closing the account keeps the ticket and cuts the tie.
      await q`delete from auth.users where id=${user}`;
      expect(await store.mine([],user)).toEqual([]);
      expect((await store.mine([{id:byAccount.id,key:KEY(2)}],null))).toHaveLength(1);
    } finally { await q`delete from auth.users where id=${user}`; }
  });
  it("keeps a state and an answer, owes one notice per answer and erases the address at closing",async()=>{
    const q=connection!.sql,store=feedbackStore(q),report={...input(),key:KEY(5),email:"cititor@example.invalid"},silent={...input(),key:KEY(6)};
    await store.submit(report,"a");await store.submit(silent,"b");
    expect(await store.answer({id:randomUUID(),status:"working",reply:null})).toBeNull();
    // Being worked on, with nothing written: the author has nothing to be told yet.
    const working=await store.answer({id:report.id,status:"working",reply:null});
    expect(working).toMatchObject({entry:{status:"working",thread:[],awaiting:false,wantsEmail:true,mailPending:false},due:null});
    expect(working!.entry.updatedAt).not.toBeNull();
    // An answer: a notice is owed until it has left; saving the same answer again owes the same one.
    const answered=await store.answer({id:report.id,status:"working",reply:"Verificăm cu sursa."});
    expect(answered!.due).toMatchObject({email:"cititor@example.invalid",key:KEY(5),status:"working",reply:"Verificăm cu sursa."});
    const again=await store.answer({id:report.id,status:"working",reply:"Verificăm cu sursa."});
    expect(again!.entry.updatedAt).toBe(answered!.entry.updatedAt);expect(again!.due).toEqual(answered!.due);
    await store.notified(answered!.due!);
    // Told, and still open: the address stays for the closing's notice, and nothing more is owed.
    expect(await store.answer({id:report.id,status:"working",reply:"Verificăm cu sursa."})).toMatchObject({entry:{wantsEmail:true,mailPending:false},due:null});
    const closed=await store.answer({id:report.id,status:"resolved",reply:"Am corectat valoarea."});
    expect(closed!.due).toMatchObject({status:"resolved",reply:"Am corectat valoarea."});
    // A notice about an answer that has since changed marks nothing.
    await store.notified(answered!.due!);
    expect((await q`select notify_email from app.feedback where id=${report.id}::uuid`)[0]!.notify_email).toBe("cititor@example.invalid");
    await store.notified(closed!.due!);
    const [row]=await q`select notify_email,notified_at,status,reply from app.feedback where id=${report.id}::uuid`;
    expect(row).toMatchObject({notify_email:null,status:"resolved",reply:"Am corectat valoarea."});expect(row!.notified_at).not.toBeNull();
    expect(await store.answer({id:report.id,status:"resolved",reply:"Am corectat valoarea."})).toMatchObject({entry:{wantsEmail:false,mailPending:false},due:null});
    // The author reads it; the one who left no address is owed nothing.
    // The author reads both answers, in the order given; the one who left no address is owed nothing.
    const [read]=await store.mine([{id:report.id,key:KEY(5)}]);
    expect(read).toMatchObject({status:"resolved",updatedAt:closed!.entry.updatedAt});
    expect(read!.thread.map(m=>[m.by,m.text])).toEqual([["admin","Verificăm cu sursa."],["admin","Am corectat valoarea."]]);
    // A refusal says why: with no answer in the conversation, the state alone is not saved.
    await expect(store.answer({id:silent.id,status:"declined",reply:null})).rejects.toBeInstanceOf(FeedbackReasonError);
    expect((await q`select status from app.feedback where id=${silent.id}::uuid`)[0]!.status).toBe("new");
    expect(await store.answer({id:silent.id,status:"declined",reply:"Așa e în sursă."})).toMatchObject({entry:{status:"declined",wantsEmail:false},due:null});
    // Once the reason stands in the conversation, the state can be set again without another text.
    expect(await store.answer({id:silent.id,status:"working",reply:null})).toMatchObject({entry:{status:"working"}});
    expect(await store.answer({id:silent.id,status:"declined",reply:null})).toMatchObject({entry:{status:"declined"}});
    // „Deschise” holds what still waits; the count of open ones is the same in both views.
    await store.submit(input(),"c");
    expect(await store.list(1,"open")).toMatchObject({total:1,open:1,all:3,filter:"open"});
    expect(await store.list(1,"all")).toMatchObject({total:3,open:1,all:3,filter:"all"});
  });
  it("keeps a conversation in both directions: the author answers a ticket proved theirs, a closed one opens again",async()=>{
    const q=connection!.sql,store=feedbackStore(q),user=`feedback-test-${randomUUID()}`;
    await q`insert into auth.users(id,name,email) values (${user},'Cititor de proba',${`${user}@example.invalid`})`;
    try {
      const mine={...input(),key:KEY(14)},owned={...input(),key:null},older={...input(),key:KEY(15)};
      await store.submit(older,"z");await store.submit(mine,"a");await store.submit(owned,"b",user);
      // Before any answer the author can add to the message; the ticket stays as it was, and the administrator sees it waits.
      expect(await store.reply({id:mine.id,key:KEY(14),message:"Este vorba de lotul 2."},"a")).toBe(true);
      expect((await store.list(1)).items.find(x=>x.id===mine.id)).toMatchObject({status:"new",awaiting:true,thread:[{by:"author",text:"Este vorba de lotul 2."}]});
      // The administrator answers: nothing waits any more. The author's updated mark moves with the administrator's steps only.
      const answered=await store.answer({id:mine.id,status:"resolved",reply:"Am corectat lotul 2."});
      expect(answered!.entry).toMatchObject({status:"resolved",awaiting:false});
      // The author answers back: the closed ticket opens again as „primit”, and heads the administrator's list.
      expect(await store.reply({id:mine.id,key:KEY(14),message:"Și lotul 3 are aceeași problemă."},"a")).toBe(true);
      // The same request sent twice is one answer.
      expect(await store.reply({id:mine.id,key:KEY(14),message:"Și lotul 3 are aceeași problemă."},"a")).toBe(true);
      const listed=await store.list(1,"open");
      expect(listed.items[0]).toMatchObject({id:mine.id,status:"new",awaiting:true});
      expect(listed.items[0]!.thread.map(m=>[m.by,m.text])).toEqual([["author","Este vorba de lotul 2."],["admin","Am corectat lotul 2."],["author","Și lotul 3 are aceeași problemă."]]);
      const [read]=await store.mine([{id:mine.id,key:KEY(14)}]);
      expect(read).toMatchObject({status:"new",updatedAt:answered!.entry.updatedAt});expect(read!.thread).toHaveLength(3);
      // The account proves its ticket with no key; a wrong key, no proof, or an unknown ticket write nothing and say nothing.
      expect(await store.reply({id:owned.id,key:null,message:"Mulțumesc."},"b",user)).toBe(true);
      expect(await store.reply({id:mine.id,key:KEY(15),message:"Nu e al meu."},"c")).toBe(false);
      expect(await store.reply({id:owned.id,key:null,message:"Nu e al meu."},"c")).toBe(false);
      expect(await store.reply({id:randomUUID(),key:KEY(14),message:"Nu există."},"c")).toBe(false);
      expect((await q`select count(*)::int n from app.feedback_messages`)[0]!.n).toBe(4);
      // Answers count against the same limits as first messages: the sixth write of a client in ten minutes waits.
      await q`truncate app.feedback_limits`;
      for(let i=0;i<5;i++)expect(await store.reply({id:older.id,key:KEY(15),message:`Completare ${i}`},"d")).toBe(true);
      await expect(store.reply({id:older.id,key:KEY(15),message:"Completare 5"},"d")).rejects.toBeInstanceOf(FeedbackLimitError);
      // A conversation takes a bounded number of answers from its author.
      await q`insert into app.feedback_messages(feedback_id,author,body) select ${older.id}::uuid,'author','x'||i from generate_series(1,${MAX_AUTHOR_REPLIES-5}::int) i`;
      await expect(store.reply({id:older.id,key:KEY(15),message:"Încă unul."},"e")).rejects.toBeInstanceOf(FeedbackThreadFullError);
      // Deleting a ticket takes its conversation with it.
      await store.remove(mine.id);
      expect((await q`select count(*)::int n from app.feedback_messages where feedback_id=${mine.id}::uuid`)[0]!.n).toBe(0);
    } finally { await q`delete from auth.users where id=${user}`; }
  });
  it("ties a message to the earlier one it follows only when the sender proves that one is theirs",async()=>{
    const q=connection!.sql,store=feedbackStore(q),user=`feedback-test-${randomUUID()}`;
    await q`insert into auth.users(id,name,email) values (${user},'Cititor de proba',${`${user}@example.invalid`})`;
    try {
      const first={...input(),key:KEY(7),message:"Valoarea din tabel pare dublată față de sursă, la contractul de lucrări din 2024, corpul B al spitalului, cel cu instalațiile."};
      const owned={...input(),key:KEY(8)};
      await store.submit(first,"a");await store.submit(owned,"b",user);
      const about=async(id:string)=>(await q`select about_id from app.feedback where id=${id}::uuid`)[0]!.about_id as string | null;
      // The key of the earlier message proves it.
      const byKey={...input(),key:KEY(9),about:{id:first.id,key:KEY(7)}};
      await store.submit(byKey,"c");expect(await about(byKey.id)).toBe(first.id);
      // The same account proves it, with no key at hand.
      const byAccount={...input(),key:KEY(10),about:{id:owned.id,key:null}};
      await store.submit(byAccount,"d",user);expect(await about(byAccount.id)).toBe(owned.id);
      // Someone else's message, a wrong key, an account's ticket without that account: the message is kept, the tie is not.
      const wrongKey={...input(),key:KEY(11),about:{id:first.id,key:KEY(8)}},noProof={...input(),key:KEY(12),about:{id:owned.id,key:null}},unknown={...input(),key:KEY(13),about:{id:randomUUID(),key:KEY(7)}};
      await store.submit(wrongKey,"e");await store.submit(noProof,"f");await store.submit(unknown,"g");
      expect(await about(wrongKey.id)).toBeNull();expect(await about(noProof.id)).toBeNull();expect(await about(unknown.id)).toBeNull();
      // The administrator reads when the earlier one was sent and its first words, cut at a word; the author reads when.
      const listed=(await store.list(1)).items.find(x=>x.id===byKey.id)!;
      const words=listed.about!.preview;
      expect(words.endsWith("…")).toBe(true);expect(words.length).toBeLessThanOrEqual(91);
      // Cut at a word: what was kept is the message's own beginning, and a space followed it.
      expect(first.message.startsWith(words.slice(0,-1))).toBe(true);expect(first.message[words.length-1]).toBe(" ");
      expect(listed.about!.at).toBe((await store.list(1)).items.find(x=>x.id===first.id)!.createdAt);
      expect((await store.mine([{id:byKey.id,key:KEY(9)}]))[0]!.aboutAt).toBe(listed.about!.at);
      expect((await store.mine([{id:first.id,key:KEY(7)}]))[0]!.aboutAt).toBeNull();
      // Deleting the earlier message keeps the later one, without the tie.
      await store.remove(first.id);
      expect(await about(byKey.id)).toBeNull();
      expect((await store.list(1)).items.find(x=>x.id===byKey.id)!.about).toBeNull();
    } finally { await q`delete from auth.users where id=${user}`; }
  });
});
