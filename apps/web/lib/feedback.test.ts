import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { feedbackAnswerInput, feedbackEmail, feedbackInput, feedbackMineInput, feedbackSourcePath, ticketLink, ticketRef } from "./feedback-shared";
import { feedbackClientKey } from "./feedback";
import { feedbackBody } from "./feedback-http";
const input = () => ({ id:randomUUID(),category:"data",message:"Valoarea afișată pare diferită de sursă.",sourcePath:"/contracte/123?token=secret#x" });
describe("anonymous feedback input", () => {
  it("retains public context without query strings or hashes", () => expect(feedbackInput(input())).toMatchObject({ sourcePath:"/contracte/123" }));
  it.each(["/anchete/private-id", "/anchete/invitatie/token", "/admin/conturi", "/login?next=/", "//evil.test", "https://evil.test/", "/\\evil.test", "/contracte/%31"])("does not attach private or unsafe context %s", path => expect(feedbackSourcePath(path)).toBeNull());
  it.each(["/despre", "/date-personale"])("attaches the pages about the project: %s", path => expect(feedbackSourcePath(`${path}?x=1`)).toBe(path));
  it("keeps an anonymous report on a private route, without attaching its identifiers", () => expect(feedbackInput({ ...input(),sourcePath:"/anchete/private-id" })).toMatchObject({ sourcePath:null }));
  it.each([{ message:"short" },{message:"x".repeat(3001)},{ category:"unknown" },{id:"bad"},{userId:"account"},{email:"not an address"},{email:"a@b"},{email:"x@y.ro\nBcc: z@y.ro"},{key:"short"},{key:"x".repeat(33)},{website:"spam"},{message:"valid length but nul\0 character"}])("rejects invalid or identifying fields %j", patch => expect(feedbackInput({...input(),...patch})).toHaveProperty("error"));
  it("limits the actual streamed request body, even without Content-Length", async () => {
    const request=new Request("http://localhost/api/feedback",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({message:"x".repeat(17000)})});
    await expect(feedbackBody(request)).rejects.toThrow("size");
  });
  it("accepts Romanian text and rejects malformed JSON", async () => {
    const request=(body:string)=>new Request("http://localhost/api/feedback",{method:"POST",headers:{"Content-Type":"application/json"},body});
    expect(await feedbackBody(request(JSON.stringify(input())))).toMatchObject({category:"data"});
    await expect(feedbackBody(request("{"))).rejects.toThrow();
  });
  it("uses only the trusted overwritten header and rotates pseudonymous rate keys", () => {
    const req=(forwarded:string)=>new Request("https://cinecastiga.ro/api/feedback",{headers:{"x-feedback-client-ip":"192.0.2.1","x-forwarded-for":forwarded}});
    const date=new Date("2026-09-30T12:00:00Z");
    const key=feedbackClientKey(req("evil"),"fixture-secret",true,date);
    expect(key).toBe(feedbackClientKey(req("other"),"fixture-secret",true,date));
    expect(key).not.toContain("192.0.2.1");
    expect(key).not.toBe(feedbackClientKey(req("evil"),"fixture-secret",true,new Date("2026-09-30T13:00:00Z")));
  });
  const KEY="AbCdEfGhIjKlMnOpQrStUvWxYz012-_9";
  it("keeps the author's key and an optional address, and a message without either", () => {
    expect(feedbackInput({ ...input(),key:KEY,email:" cititor@example.ro " })).toMatchObject({ key:KEY,email:"cititor@example.ro" });
    expect(feedbackInput(input())).toMatchObject({ key:null,email:null });
    expect(feedbackInput({ ...input(),email:"" })).toMatchObject({ email:null });
    expect(feedbackEmail(undefined)).toBeNull();
  });
  it("keeps which earlier message a new one follows, with the key that proves it, and drops a broken tie", () => {
    const earlier=randomUUID(), base=input();
    expect(feedbackInput(base)).toMatchObject({ about:null });
    expect(feedbackInput({ ...base,about:earlier,aboutKey:KEY })).toMatchObject({ about:{ id:earlier,key:KEY } });
    // An account's ticket has no key in the browser: the account proves it on the server.
    expect(feedbackInput({ ...base,about:earlier })).toMatchObject({ about:{ id:earlier,key:null } });
    expect(feedbackInput({ ...base,about:"bad",aboutKey:KEY })).toMatchObject({ about:null });
    expect(feedbackInput({ ...base,about:earlier,aboutKey:"short" })).toMatchObject({ about:{ id:earlier,key:null } });
    // A message cannot follow itself.
    expect(feedbackInput({ ...base,about:base.id })).toMatchObject({ about:null });
  });
  it("reads the private link's tail and nothing else", () => {
    const id=randomUUID();
    expect(ticketRef(`#${id}.${KEY}`)).toEqual({ id,key:KEY });
    expect(ticketLink("https://cinecastiga.ro",{ id,key:KEY })).toBe(`https://cinecastiga.ro/mesaje#${id}.${KEY}`);
    for (const bad of ["",`#${id}`,`#${id}.short`,`#${id}.${KEY}.more`,`#bad.${KEY}`,null,42]) expect(ticketRef(bad)).toBeNull();
  });
  it("asks about at most fifty tickets, each with a whole key", () => {
    const ref=() => ({ id:randomUUID(),key:KEY });
    expect(feedbackMineInput({ tickets:[ref(),ref()] })).toHaveLength(2);
    expect(feedbackMineInput({ tickets:[] })).toEqual([]);
    for (const bad of [null,{},{ tickets:"x" },{ tickets:[{ id:"bad",key:KEY }] },{ tickets:[{ ...ref(),extra:1 }] },{ tickets:Array.from({ length:51 },ref) },{ tickets:[],more:1 }]) expect(feedbackMineInput(bad)).toHaveProperty("error");
  });
  it("takes the administrator's state and answer; an empty answer is none", () => {
    const id=randomUUID();
    expect(feedbackAnswerInput({ id,status:"resolved",reply:"  Am corectat valoarea.  " })).toEqual({ id,status:"resolved",reply:"Am corectat valoarea." });
    expect(feedbackAnswerInput({ id,status:"working",reply:"   " })).toEqual({ id,status:"working",reply:null });
    expect(feedbackAnswerInput({ id,status:"resolved" })).toEqual({ id,status:"resolved",reply:null });
    // A refusal says why: the author must not be left with „Nu schimbăm” and nothing else.
    expect(feedbackAnswerInput({ id,status:"declined" })).toEqual({ error:"Scrie motivul: autorul îl citește." });
    expect(feedbackAnswerInput({ id,status:"declined",reply:"  " })).toHaveProperty("error");
    expect(feedbackAnswerInput({ id,status:"declined",reply:"Așa e în sursă." })).toEqual({ id,status:"declined",reply:"Așa e în sursă." });
    for (const bad of [{ id:"bad",status:"new" },{ id,status:"done" },{ id,status:"new",reply:7 },{ id,status:"new",reply:"x".repeat(3001) },{ id,status:"new",email:"a@b.ro" }]) expect(feedbackAnswerInput(bad)).toHaveProperty("error");
  });
});
