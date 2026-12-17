import {createHash} from 'node:crypto';
/** Failure-only diagnostics. Secrets and transient download URLs are never retained. */
const secretKey = /authorization|cookie|token|csrf|xsrf|password|passwd|secret|session|noticeDocumentUrl/i;
export function diagnosticText(text: string): string {
 return text.replace(/<(?:input|meta)\b[^>]*>/gi, tag => /\bname\s*=\s*["'][^"']*(?:token|csrf|xsrf|password|session)[^"']*["']/i.test(tag)
  ? tag.replace(/\b(?:value|content)\s*=\s*(["'])[\s\S]*?\1/gi, 'value="[redacted]"') : tag).replace(/(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi,'$1[redacted]@')
  .replace(/Bearer\s+[^\s"'<>]+/gi,'Bearer [redacted]')
  .replace(/(\/noticedoc\/)[a-z0-9]+/gi,'$1[redacted]')
  .replace(/((?:["']?(?:[\w-]*(?:token|csrf|xsrf|password|passwd|secret|cookie|session)[\w-]*|authorization)["']?)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;<>]+)/gi,'$1[redacted]');
}
export function sanitizeDiagnostics(value: unknown, depth=0): unknown {
 if(value===undefined)return undefined;
 if(depth>20)return '[depth limit]';
 if(value===null||typeof value==='boolean'||typeof value==='number')return value;
 if(typeof value==='string')return diagnosticText(value).replace(/\u0000/g,'');
 if(Array.isArray(value))return value.map(v=>sanitizeDiagnostics(v,depth+1));
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,secretKey.test(k)?'[redacted]':sanitizeDiagnostics(v,depth+1)]));
 return String(value);
}
export function diagnosticError(error: unknown, depth=0): unknown {
 if(depth>6)return {truncated:true};
 if(!(error instanceof Error))return sanitizeDiagnostics(error);
 const extra=error as Error&{code?:unknown;errno?:unknown;syscall?:unknown;address?:unknown;port?:unknown;errors?:unknown[]};
 return sanitizeDiagnostics({name:error.name,message:error.message,stack:error.stack,code:extra.code,errno:extra.errno,syscall:extra.syscall,address:extra.address,port:extra.port,
  ...(error.cause?{cause:diagnosticError(error.cause,depth+1)}:{}),...(extra.errors?{errors:extra.errors.map(e=>diagnosticError(e,depth+1))}:{})});
}
export interface CollectionDiagnostics {request?:unknown;response?:unknown;phase?:string;context?:unknown;[key:string]:unknown}
export class CollectionTransportError extends Error {
 constructor(error:unknown,public diagnostics:CollectionDiagnostics){super(error instanceof Error?error.message:String(error),{cause:error});this.name='CollectionTransportError';}
}
/** Classify transport failures without retaining proxy credentials from raw errors. */
export function retryableProxyTransport(error:unknown):boolean {
 const codes=new Set(['ECONNRESET','ECONNREFUSED','ETIMEDOUT','EHOSTUNREACH','ENETUNREACH','EAI_AGAIN','UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT','UND_ERR_SOCKET','UND_ERR_ABORTED']);
 for(let depth=0;depth<6&&error instanceof Error;depth++,error=error.cause){
  if(codes.has(String((error as Error&{code?:string}).code)))return true;
 }
 return false;
}
/** The first error code in a cause chain (e.g. UND_ERR_SOCKET), never a message: messages can name the proxy. */
export function transportErrorCode(error:unknown):string|undefined {
 for(let depth=0;depth<6&&error instanceof Error;depth++,error=error.cause){
  const code=(error as Error&{code?:unknown}).code;
  if(typeof code==='string'&&/^[A-Z][A-Z0-9_]{1,40}$/.test(code))return code;
 }
 return undefined;
}
/** How a failed SEAP API request through a proxy is treated. A known transport code is the proxy's retryable
 * failure. An unrecognised failure before SEAP answered anything is attributed to the proxy too, as for documents:
 * the per-proxy circuit isolates it, the task is retried, and runCollectionRequest stops all collection when several
 * proven proxies fail alike. Without a proxy, or after SEAP answered, nothing changes. */
export function classifyProxyTransport(error:unknown,{proxy,status}:{proxy:boolean;status?:number|undefined}):{retryableProxyTransport:boolean;unclassifiedTransport?:true;transportCode?:string} {
 const code=transportErrorCode(error),known=proxy&&retryableProxyTransport(error),unclassified=proxy&&!known&&status===undefined;
 return {retryableProxyTransport:known||unclassified,...(unclassified?{unclassifiedTransport:true as const}:{}),...(code?{transportCode:code}:{})};
}
/** SEAP reports its own database failures (EnlistTransaction, a closed reader, a mapping
 * error) as HTTP 400 with an "Eroare de sistem <code>" body. They pass on a later attempt. */
export function seapSystemError(diagnostics: CollectionDiagnostics|undefined): boolean {
 const body=(diagnostics?.response as {body?:unknown}|undefined)?.body;
 const first=Array.isArray(body)?body[0]:body;
 return typeof first==='string'&&/^Eroare de sistem\b/.test(first.trim());
}
/** SEAP's API also answers some internal failures with a redirect to its error page (HTTP 302 to
 * /assets/errors/internal-error.htm: 18 October and 15 November 2026, a few awards in one second while the
 * rest answered). Like "Eroare de sistem" they pass on a later attempt: never a reason to stop collection. */
export function seapInternalErrorLocation(location: unknown): boolean {
 return typeof location==='string'&&/^(?:https?:\/\/(?:www\.)?e-licitatie\.ro)?\/assets\/errors\/internal-error\.htm(?:[?#]|$)/i.test(location.trim());
}
export function seapInternalErrorRedirect(status: number, diagnostics: CollectionDiagnostics|undefined): boolean {
 if(!(status>=300&&status<400))return false;
 const headers=(diagnostics?.response as {headers?:unknown}|undefined)?.headers;
 if(!headers||typeof headers!=='object')return false;
 const location=Object.entries(headers as Record<string,unknown>).find(([name])=>name.toLowerCase()==='location')?.[1];
 return seapInternalErrorLocation(location);
}
export function responseDiagnosticBody(bytes: Uint8Array, complete: boolean) {
 const text=Buffer.from(bytes).toString('utf8');
 let body:unknown=text;try{body=JSON.parse(text);}catch{}
 return {body:sanitizeDiagnostics(body),receivedBytes:bytes.byteLength,sha256:createHash('sha256').update(bytes).digest('hex'),complete,encoding:'utf8',redacted:true};
}
