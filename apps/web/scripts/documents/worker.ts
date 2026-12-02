import {createDb} from '@seap/db';
import {setTimeout as pause} from 'node:timers/promises';
import {runAutomaticCollector} from '../../lib/documents/collection';
import {runWorkerOnce} from '../../lib/documents/worker';
import {loadDocumentProxy} from '../../lib/documents/proxy';
import {classifyDocumentBatch} from '../../lib/documents/classify';
import {closeSharedBrowser} from '../../lib/documents/browser-pool';
import {stallWatchdog} from '../../lib/documents/watchdog';
const stop=new AbortController();
process.once('SIGTERM',()=>stop.abort());process.once('SIGINT',()=>stop.abort());
if(process.env.DOCUMENTS_ENABLED!=='true'){
 console.log('Document queue disabled; no database or SEAP requests will be made.');
 if(!process.argv.includes('--once'))while(!stop.signal.aborted){try{await pause(60_000,undefined,{signal:stop.signal});}catch{break;}}
 process.exit(0);
}
// Reject a bad/missing required proxy before claiming any queued job.
try{await loadDocumentProxy();}catch{console.error('Configurația proxy pentru documente este invalidă. Workerul nu a preluat niciun job.');process.exit(1);}
// Up to 100 network lanes share the pool: a connection is taken only for each request (lib/documents/seap.ts).
const {sql}=createDb(undefined,{max:30});
// A loop that stopped turning (1 December 2026: the process stayed up for 17 hours with nothing working) ends the
// process; the container's restart policy starts it again and the jobs are recovered at start.
const dog=stallWatchdog(silent=>{console.error(JSON.stringify({event:'documents-stalled',silentSeconds:Math.round(silent/1000)}));process.exit(1);});
try{do{try{dog.beat();const [control]=await sql`select maintenance from app.collection_control where id=1`;if(!control?.maintenance)await classifyDocumentBatch(sql);const automatic=!process.argv.includes('--once')&&await runAutomaticCollector(sql,stop.signal,undefined,dog.beat);dog.rest();const worked=automatic||await runWorkerOnce(sql,stop.signal);if(process.argv.includes('--once'))break;if(!worked)await pause(3000,undefined,{signal:stop.signal});}catch(error){if(stop.signal.aborted)break;console.error('Document worker:',error instanceof Error?error.message:'failed');if(process.argv.includes('--once')){process.exitCode=1;break;}await pause(5000,undefined,{signal:stop.signal});}}while(!stop.signal.aborted);}finally{dog.stop();await closeSharedBrowser();await sql.end({timeout:5});}
