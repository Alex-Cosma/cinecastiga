import { createHmac } from "node:crypto";
import { limitAddress } from "./client-address";
import { createDb, type DbSql } from "@seap/db";
import { feedbackClosed, type FeedbackAnswer, type FeedbackCategory, type FeedbackEntry, type FeedbackFilter, type FeedbackInput, type FeedbackPage, type FeedbackStatus, type FeedbackTicket, type TicketRef } from "./feedback-shared";

const globalDb = globalThis as unknown as { feedbackSql?:DbSql };
export const feedbackDb = () => globalDb.feedbackSql ??= createDb().sql;
export class FeedbackLimitError extends Error {}
export class FeedbackConflictError extends Error {}

export function feedbackClientKey(request:Request, secret:string, production:boolean, now = new Date()):string {
  // The address Caddy established, an IPv6 one by its /64 (lib/client-address.ts).
  const address = limitAddress(request, production);
  return createHmac("sha256",secret).update(`feedback:${now.toISOString().slice(0,13)}:${address}`).digest("hex");
}

/** What a notice needs, read with the answer it tells about; `stamp` is that answer's moment, so a later one is not marked as told. */
export interface FeedbackNoticeDue { id:string; email:string; key:string | null; status:FeedbackStatus; reply:string | null; createdAt:string; stamp:string }

const iso = (value:unknown) => value === null || value === undefined ? null : new Date(value as string).toISOString();
const shared = (row:Record<string,unknown>) => ({ id:String(row.id), category:row.category as FeedbackCategory, message:String(row.message),
  sourcePath:row.source_path === null ? null : String(row.source_path), createdAt:iso(row.created_at)!, status:row.status as FeedbackStatus,
  reply:row.reply === null ? null : String(row.reply), updatedAt:iso(row.updated_at) });
/** The first words of the message a ticket follows, cut at a word. */
const preview = (text:string) => text.length <= 90 ? text : `${text.slice(0,90).replace(/\s+\S*$/,"")}…`;
/** Is a notice owed? The author asked for one, there is something to tell (an answer, or the ticket is closed), and this answer was not told. */
const owed = (row:Record<string,unknown>) => row.notify_email !== null && row.updated_at !== null && (row.reply !== null || feedbackClosed(row.status as FeedbackStatus))
  && !(row.notified_at !== null && new Date(row.notified_at as string) >= new Date(row.updated_at as string));
const entry = (row:Record<string,unknown>):FeedbackEntry => ({ ...shared(row), reachable:row.access_key !== null || row.user_id !== null,
  account:row.account === null || row.account === undefined ? null : String(row.account), wantsEmail:row.notify_email !== null, mailPending:owed(row),
  about:row.about_at === null || row.about_at === undefined ? null : { at:iso(row.about_at)!, preview:preview(String(row.about_message)) } });

export function feedbackStore(q:DbSql = feedbackDb()) {
  return {
    /** `userId`: the signed-in author, so the ticket also stands in the account. */
    async submit(input:FeedbackInput, clientKey:string, userId:string | null = null):Promise<void> {
      await q.begin(async tx => {
        // One tiny serialized transaction enforces limits across app instances and duplicate requests.
        await tx`select pg_advisory_xact_lock(864029301)`;
        const [existing] = await tx`select category,message,source_path,access_key from app.feedback where id=${input.id}::uuid`;
        if (existing) {
          if (existing.category !== input.category || existing.message !== input.message || existing.source_path !== input.sourcePath || existing.access_key !== input.key) throw new FeedbackConflictError();
          return;
        }
        await tx`delete from app.feedback_limits where expires_at <= now()`;
        for (const [key,maximum,seconds] of [[`client:${clientKey}`,5,600],["global",100,3600]] as const) {
          const [row] = await tx`insert into app.feedback_limits(key,count,expires_at) values (${key},1,now()+${seconds}*interval '1 second')
            on conflict(key) do update set count=app.feedback_limits.count+1 returning count`;
          if (Number(row!.count)>maximum) throw new FeedbackLimitError();
        }
        // The tie to an earlier message holds only when the sender proves that one is theirs: its key, or the same account.
        const [earlier] = input.about ? await tx`select id from app.feedback where id=${input.about.id}::uuid
          and ((access_key is not null and access_key = ${input.about.key}::text) or (user_id is not null and user_id = ${userId}::text))` : [];
        await tx`insert into app.feedback(id,category,message,source_path,access_key,user_id,notify_email,about_id)
          values (${input.id}::uuid,${input.category},${input.message},${input.sourcePath},${input.key},${userId},${input.email},${earlier ? String(earlier.id) : null}::uuid)`;
      });
    },
    /** The administrator's list, newest first, ten a page: the tickets still open, or all of them. */
    async list(requestedPage:number, filter:FeedbackFilter = "all"):Promise<FeedbackPage> {
      return q.begin("isolation level repeatable read read only", async tx => {
        const [count] = await tx`select count(*)::int total, (count(*) filter (where status in ('new','working')))::int open from app.feedback`;
        const open = Number(count!.open), all = Number(count!.total), total = filter === "open" ? open : all, pages = Math.max(1,Math.ceil(total/10)), page = Math.min(requestedPage,pages);
        const rows = await tx`select f.id,f.category,f.message,f.source_path,f.created_at,f.status,f.reply,f.updated_at,f.access_key,f.user_id,f.notify_email,f.notified_at,u.name account,
            a.created_at about_at,a.message about_message
          from app.feedback f left join auth.users u on u.id=f.user_id left join app.feedback a on a.id=f.about_id
          where ${filter === "all"}::boolean or f.status in ('new','working')
          order by f.created_at desc,f.id desc limit 10 offset ${(page-1)*10}`;
        return { total,open,all,page,pages,filter,items:rows.map(entry) };
      });
    },
    async remove(id:string):Promise<void> { await q`delete from app.feedback where id=${id}::uuid`; },
    /**
     * The administrator's state and answer. `updated_at` moves only when one of them changed, so saving the same thing
     * twice tells the author nothing new. Returns the ticket as listed and, when the author asked for a notice and
     * there is something to tell (an answer, or the ticket was closed) that was not told yet, what the notice needs.
     */
    async answer(input:FeedbackAnswer):Promise<{ entry:FeedbackEntry; due:FeedbackNoticeDue | null } | null> {
      return q.begin(async tx => {
        const [before] = await tx`select status,reply from app.feedback where id=${input.id}::uuid for update`;
        if (!before) return null;
        if (before.status !== input.status || before.reply !== input.reply)
          await tx`update app.feedback set status=${input.status},reply=${input.reply},updated_at=date_trunc('milliseconds',now()) where id=${input.id}::uuid`;
        const [row] = await tx`select f.id,f.category,f.message,f.source_path,f.created_at,f.status,f.reply,f.updated_at,f.access_key,f.user_id,f.notify_email,f.notified_at,u.name account,
            a.created_at about_at,a.message about_message
          from app.feedback f left join auth.users u on u.id=f.user_id left join app.feedback a on a.id=f.about_id where f.id=${input.id}::uuid`;
        const listed = entry(row!);
        const due = listed.mailPending
          ? { id:listed.id, email:String(row!.notify_email), key:row!.access_key === null ? null : String(row!.access_key), status:listed.status, reply:listed.reply, createdAt:listed.createdAt, stamp:listed.updatedAt! }
          : null;
        return { entry:listed,due };
      }) as Promise<{ entry:FeedbackEntry; due:FeedbackNoticeDue | null } | null>;
    },
    /** The notice left: it is marked, and the address is erased once the ticket is closed (its one purpose is served). */
    async notified(due:FeedbackNoticeDue):Promise<void> {
      await q`update app.feedback set notified_at=now(), notify_email=case when status in ('resolved','declined') then null else notify_email end
        where id=${due.id}::uuid and updated_at=${due.stamp}::timestamptz`;
    },
    /** The author's own tickets: those whose key this browser holds and, signed in, those of the account. Newest first. */
    async mine(refs:TicketRef[], userId:string | null = null):Promise<FeedbackTicket[]> {
      if (refs.length === 0 && userId === null) return [];
      const rows = await q`select f.id,f.category,f.message,f.source_path,f.created_at,f.status,f.reply,f.updated_at,
          (f.user_id is not null and f.user_id = ${userId}::text) by_account, a.created_at about_at
        from app.feedback f left join app.feedback a on a.id=f.about_id
        where (f.id,f.access_key) in (select * from unnest(${refs.map(ref => ref.id)}::uuid[],${refs.map(ref => ref.key)}::text[]))
           or (f.user_id is not null and f.user_id = ${userId}::text)
        order by f.created_at desc,f.id desc limit 150`;
      return rows.map(row => ({ ...shared(row), by:row.by_account ? "account" as const : "browser" as const, aboutAt:iso(row.about_at) }));
    },
  };
}
