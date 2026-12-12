import {
  accountStatus, registerAccount, requestOwner, setAccountMemory, signIn, signOut, withAccount,
  rememberAccount, resumeAccount, forgetAccountReturn, createRecovery, recoverAccount, lastAccountChat,
  googleIdentities, verifyAccountPassword, issueLinkedAccountSession, revokeOtherAccountSessions,
} from './lib/personal-accounts.mjs';
import { googleSignIn } from './lib/google-accounts.mjs';
import { exportWorkspace, recoverWorkspaceRestores, restoreWorkspace, workspaceArchiveScope } from './lib/workspace-portability.mjs';
import { fileChunks, readRestoreRequest } from './lib/workspace-archive.mjs';
import { chatMemory, chatRecord, newChatWithSetup, updateMemory } from './lib/chat-settings.mjs';
import { checkChatId, forgetChat, personalDevice, storageContext, workspaceChange } from './lib/account-workspace.mjs';
import {conversationPlan,conversationSetup,queueConversation} from './lib/conversations.mjs';
import { MODEL_QUALIFICATION_VERSION } from './lib/model-qualification.mjs';
import {reviewDateHints,trendSetup,createTrend,queueTrendCalculation,saveTrendTool,queueTrendToolRun} from './lib/trend-tasks.mjs';
import {runtimePorts} from './lib/runtime-ports.mjs';
import {installShutdownHandlers} from './lib/server-shutdown.mjs';
import {recommendTool,createToolTask,queueToolRun,queueToolCalculation} from './lib/reusable-tools.mjs';
import {requireApproval} from './lib/model-download.mjs';
import {recommendation,checkInstall} from './lib/model-selection.mjs';
import {hasReleasedWeights} from './lib/personal-storage.mjs';
import {chatSetupOffer, chatSetupStatus, approveChatSetup, startInstallChatSetup} from './lib/chat-setup.mjs';
import {modelInventory} from './lib/model-inventory.mjs';
import {models as modelRecords, modelSummaries} from './lib/model-records.mjs';
import {modelRoute, PREFLIGHT_HEADERS} from './lib/model-routes.mjs';
import { memoryOf, withMemoryText } from './lib/memory.mjs';
import { extractDocument, documentLimit } from './lib/documents.mjs';
import { addWebAssets } from './lib/web-assets.mjs';
import { jsonBody } from './lib/json-body.mjs';
import { withLiveReply } from './lib/reply-stream.mjs';
import { createServer } from "node:http";
import {
  readFile,
  writeFile,
  mkdir,
  rename,
  rm,
} from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { Readable, Transform } from "node:stream";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import path from "node:path";
import { state, save, device } from "./lib/actors.mjs";
import { profile, root, dashboard } from "./lib/data.mjs";
import { health } from "./lib/health.mjs";
import {
  initializeWorker,
  createTask,
  enqueue,
  cancelJob,
  stopWorker,
  enqueueWelcomeInstall,
} from "./lib/jobs.mjs";
const port = process.env.LOCAL_LAB_DEVELOPMENT_PORT_PROFILE?runtimePorts().api:Number(process.env.PORT ?? 4173),
  localOrigin = `http://127.0.0.1:${port}`;
await mkdir(root, { recursive: true });
let token;
try {
  token = (await readFile(path.join(root, "pairing-token"), "utf8")).trim();
} catch (e) {
  if (e.code !== "ENOENT") throw e;
  token = randomBytes(32).toString("hex");
  await writeFile(path.join(root, "pairing-token"), token, { mode: 0o600 });
}
let hostedOrigin = process.env.LOCAL_LAB_ORIGIN;
try {
  hostedOrigin ??= (
    await readFile(path.join(root, "allowed-origin"), "utf8")
  ).trim();
} catch {}
if (hostedOrigin && new URL(hostedOrigin).origin !== hostedOrigin)
  throw Error("LOCAL_LAB_ORIGIN must be one exact origin");
const allowed = new Set([localOrigin, ...(hostedOrigin ? [hostedOrigin] : [])]);
const google = googleSignIn({
  clientId: process.platform === 'darwin' ? process.env.LOCAL_LAB_GOOGLE_CLIENT_ID : '',
  accounts: {
    current: token => accountStatus(token).account,
    links: googleIdentities,
    checkPassword: verifyAccountPassword,
    issue: issueLinkedAccountSession,
    revokeOthers: revokeOtherAccountSessions,
  },
});
const publicFiles = new Map();
// Explicit inventory of built frontend assets only. No dynamic filesystem path capability.
await addWebAssets(publicFiles,import.meta.url,"/app/");
const server = createServer(async (req, res) => {
  const origin = req.headers.origin,
    headers = {
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
      Vary: "Origin",
      "Content-Security-Policy":
        "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    };
  const send = (status, data) => {
    res.writeHead(status, { ...headers, "Content-Type": "application/json" });
    res.end(JSON.stringify(data));
  };
  if (req.headers.host !== `127.0.0.1:${port}`)
    return send(403, { error: "Unapproved Host" });
  if (origin && !allowed.has(origin))
    return send(403, { error: "Unapproved Origin" });
  if (origin) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  const url = new URL(req.url, localOrigin),
    pathname = url.pathname;
  if (pathname.startsWith("/api/")) {
    if (req.method === "OPTIONS") {
      res.writeHead(204, { ...headers, ...PREFLIGHT_HEADERS });
      return res.end();
    }
    const supplied = String(req.headers.authorization ?? "");
    const expected = "Bearer " + token;
    if (
      Buffer.byteLength(supplied) !== Buffer.byteLength(expected) ||
      !timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))
    )
      return send(401, { error: "Pair with the local token to connect" });
    const sessionToken = req.headers['x-local-lab-session'];
    const route = async () => {
      if (pathname === '/api/health' && req.method === 'GET') {
        const environment = await health();
        const localGoogle = (!origin || origin === localOrigin) && (google.available || Boolean(sessionToken && google.status(sessionToken).linked));
        const chat = await chatSetupStatus(environment);
        return send(200, { ...environment, chatSetup:chat.offer, chatReady:chat.ready, chatReadyModel:chat.model, chatSetupError:chat.error, accounts:accountStatus(sessionToken), googleSignIn:localGoogle, googleLinkAvailable:google.available });
      }
      if (pathname.startsWith('/api/accounts/google/')) {
        if (origin && origin !== localOrigin) return send(403, { error: 'Use Google sign-in in the local workspace on this Mac.' });
        const action = pathname.slice('/api/accounts/google/'.length);
        if (action === 'status' && req.method === 'GET') return send(200, google.status(sessionToken));
        if (!google.available && action !== 'unlink') return send(503, { error: 'Google sign-in is unavailable in this build.' });
        if (req.method !== 'POST' || !['start', 'finish', 'cancel', 'unlink'].includes(action)) return send(404, { error: 'Unknown sign-in action.' });
        const result = await google[action](await jsonBody(req), sessionToken);
        if (result.token) headers['Set-Cookie'] = 'LocalLabTripSession=' + result.token + '; HttpOnly; SameSite=Strict; Path=/api/conversations/trip-source';
        return send(200, result);
      }
      if (['/api/accounts/register', '/api/accounts/sign-in'].includes(pathname) && req.method === 'POST') {
        const creating = pathname.endsWith('/register');
        const session = await (creating ? registerAccount : signIn)(await jsonBody(req));
        // The native navigation delegate verifies public trip links independently.
        headers['Set-Cookie'] = 'LocalLabTripSession=' + session.token + '; HttpOnly; SameSite=Strict; Path=/api/conversations/trip-source';
        return send(creating ? 201 : 200, session);
      }
      if(pathname==='/api/accounts/delete' && req.method==='POST'){const {deleteAccount}=await import('./lib/account-deletion.mjs');return send(200,await deleteAccount(sessionToken,await jsonBody(req)));}
      if (['/api/accounts/resume','/api/accounts/recover'].includes(pathname) && req.method==='POST') {
        const input=await jsonBody(req);
        const session=pathname.endsWith('/resume')?resumeAccount(input.credential):await recoverAccount(input);
        headers['Set-Cookie']='LocalLabTripSession='+session.token+'; HttpOnly; SameSite=Strict; Path=/api/conversations/trip-source';
        return send(200,session);
      }
      if (pathname === '/api/accounts/remember' && req.method === 'POST') return send(200,rememberAccount(sessionToken));
      if (pathname === '/api/accounts/forget-return' && req.method === 'POST') { forgetAccountReturn(sessionToken); return send(200,{ok:true}); }
      if (pathname === '/api/accounts/recovery' && req.method === 'POST') return send(200,await createRecovery(sessionToken,(await jsonBody(req)).password));
      if (pathname === '/api/accounts/last-chat') {
        const owner=requestOwner(sessionToken);
        if(req.method==='GET') {
          const saved=lastAccountChat(sessionToken);
          const records=await withAccount(owner,state);
          return send(200,{chatId:records['task:'+saved.chatId]?.kind==='conversation'?saved.chatId:null});
        }
        if(req.method==='POST') {
          const {chatId}=await jsonBody(req), records=await withAccount(owner,state);
          if(chatId!==null && records['task:'+chatId]?.kind!=='conversation')throw Error('Conversation unavailable.');
          return send(200,lastAccountChat(sessionToken,chatId));
        }
      }
      if (pathname === '/api/accounts/memory' && req.method === 'POST')
        return send(200, setAccountMemory(sessionToken,(await jsonBody(req)).allowed));
      if (pathname === '/api/accounts/sign-out' && req.method === 'POST') {
        signOut(sessionToken);
        headers['Set-Cookie'] = 'LocalLabTripSession=; Max-Age=0; HttpOnly; SameSite=Strict; Path=/api/conversations/trip-source';
        return send(200, { signedOut: true });
      }
      return withAccount(requestOwner(sessionToken), handleWorkspace);
    };
    try {
      const mutation = ['POST', 'PATCH', 'DELETE'].includes(req.method);
      return await (mutation ? workspaceChange(async () => {
        // Finish any interrupted account transaction before admitting another mutation.
        await recoverWorkspaceRestores();
        return route();
      }) : route());
    } catch (error) {
      if (res.headersSent) return res.destroy();
      return send(error.status ?? 400, { error: error.message });
    } finally {
      if (req.method === 'POST' && pathname.startsWith('/api/accounts/')) google.cancelRevoked();
    }
    async function handleWorkspace() {
      if(['POST','PATCH','DELETE'].includes(req.method) && (await state()).accountDeletion)throw Error('Account deletion is in progress. Retry deletion from Account & storage.');
      if(pathname==='/api/profiles' && req.method==='POST') {
        const {editProfile}=await import('./lib/personal-profiles.mjs');return send(200,await editProfile(null,await jsonBody(req),enqueue,cancelJob));
      }
      const personalProfile=pathname.match(/^\/api\/profiles\/([a-f0-9-]{36})$/);
      if(personalProfile && req.method==='POST') {
        const {editProfile}=await import('./lib/personal-profiles.mjs');return send(200,await editProfile(personalProfile[1],await jsonBody(req),enqueue,cancelJob));
      }

      if ((req.method === 'POST' && ['/api/workspace/export', '/api/workspace/restore'].includes(pathname)) ||
          (req.method === 'GET' && pathname === '/api/workspace/export-scope')) {
        if (origin && origin !== localOrigin) return send(403, { error: 'Open Account & storage on this Mac.' });
        if (!accountStatus(sessionToken).account) return send(401, { error: 'Sign in to transfer a workspace.' });
        if (pathname.endsWith('/export-scope')) return send(200, await workspaceArchiveScope());
        if (pathname.endsWith('/export')) {
          const { passphrase, exclusions } = await jsonBody(req);
          const { handle, size } = await exportWorkspace(passphrase, exclusions);
          try {
            res.writeHead(200, { ...headers, 'Content-Type': 'application/vnd.local-lab.workspace',
              'Content-Disposition': 'attachment; filename="Local Lab Workspace.locallab"', 'Content-Length': size });
            await pipeline(Readable.from(fileChunks(handle, size)), res);
          } finally { await handle.close(); }
          return;
        }
        const { archive, passphrase } = await readRestoreRequest(req);
        try { return send(200, await restoreWorkspace(archive, passphrase)); }
        finally { await archive.close(); }
      }
      if (pathname === '/api/chat-model/prepare' && req.method === 'POST') {
        const input = await jsonBody(req);
        const job = await approveChatSetup(input, await chatSetupOffer(await health()), enqueue, enqueueWelcomeInstall);
        return send(202,{jobId:job.id,status:job.status});
      }
      // Rough cloud API price of the tokens processed on this Mac (lib/usage-meter.mjs). Local data only.
      if (pathname === '/api/usage/cloud-cost') {
        const { usageRoute } = await import('./lib/usage-meter.mjs');
        const handled = await usageRoute({ method: req.method, pathname, searchParams: url.searchParams, read: state });
        return send(handled.status, handled.body);
      }
      if (pathname === '/api/models/storage' && req.method === 'GET') {
        const { storageInventory } = await import('./lib/personal-storage.mjs');
        return send(200, await storageInventory(await storageContext()));
      }
      if (pathname === '/api/models/storage/release' && req.method === 'POST') {
        const { artifactId } = await jsonBody(req);
        const { releaseStorage } = await import('./lib/personal-storage.mjs');
        return send(200, await releaseStorage({ ...await storageContext(), artifactId, persistReference: save }));
      }
      const settings = pathname.match(/^\/api\/conversations\/([a-f0-9-]{36})\/(new|memory|delete)$/);
      if (settings) {
        const [, id, action] = settings;
        if (action === 'memory' && req.method === 'GET') {
          const records = await state();
          return send(200, chatMemory(records, chatRecord(records, id)));
        }
        if (req.method === 'POST') {
          const input = await jsonBody(req);
          if (action === 'memory') return send(200, await updateMemory(id, input));
          if (action === 'new') return send(201, await newChatWithSetup(id, input));
          if (action === 'delete') return send(200, await forgetChat(id, input));
        }
      }
      // Pins on one chat (lib/chat-pins.mjs).
      const pins = pathname.match(/^\/api\/conversations\/([a-f0-9-]{36})\/pins(?:\/([a-f0-9-]{36}))?$/);
      if (pins) {
        const { addPin, removePin } = await import('./lib/chat-pins.mjs');
        if (req.method === 'POST' && !pins[2]) return send(200, await addPin(pins[1], await jsonBody(req)));
        if (req.method === 'DELETE') return send(200, await removePin(pins[1], pins[2] ?? (await jsonBody(req)).id));
      }
      // About you and model memory (lib/memory.mjs). Local only; never sent to Relay.
      if (pathname === '/api/memory' || pathname.startsWith('/api/memory/')) {
        const memory = await import('./lib/memory.mjs');
        const item = pathname.match(/^\/api\/memory\/([a-f0-9-]{36})$/);
        if (pathname === '/api/memory' && req.method === 'GET') return send(200, await memory.listMemory());
        if (pathname === '/api/memory' && req.method === 'POST') return send(201, await memory.addMemory(await jsonBody(req)));
        if (pathname === '/api/memory' && req.method === 'DELETE') {
          if ((await jsonBody(req)).confirm !== true) throw Error('Confirm deleting all memory.');
          return send(200, await memory.clearMemory());
        }
        if (pathname === '/api/memory/settings' && req.method === 'PATCH') return send(200, await memory.memorySettings(await jsonBody(req)));
        if (pathname === '/api/memory/suggestions/dismiss' && req.method === 'POST') return send(200, await memory.dismissSuggestion(await jsonBody(req)));
        if (pathname === '/api/memory/restore' && req.method === 'POST') return send(200, await memory.restoreMemory(await jsonBody(req)));
        if (pathname === '/api/memory/forgotten/dismiss' && req.method === 'POST') return send(200, await memory.dismissForgotten(await jsonBody(req)));
        if (item && req.method === 'PATCH') return send(200, await memory.editMemoryItem(item[1], await jsonBody(req)));
        if (item && req.method === 'DELETE') return send(200, await memory.deleteMemoryItem(item[1]));
        // Older chats kept in memory (lib/memory-archive.mjs).
        if (pathname.startsWith('/api/memory/archive')) {
          const archive = await import('./lib/memory-archive.mjs');
          const kept = pathname.match(/^\/api\/memory\/archive\/(examples|chats)\/([a-f0-9-]{32,36})$/);
          if (pathname === '/api/memory/archive' && req.method === 'GET') return send(200, await archive.listArchive(url.searchParams.has('days') ? Number(url.searchParams.get('days')) : undefined));
          if (pathname === '/api/memory/archive/compact' && req.method === 'POST') {
            const { previewToken } = await jsonBody(req);
            // Already inside this request's workspace change.
            return send(200, await archive.compactChats({ manual: true, previewToken }));
          }
          if (kept && req.method === 'DELETE')
            return send(200, kept[1] === 'examples' ? await archive.deleteArchivedExample(kept[2]) : await archive.deleteArchivedChat(kept[2]));
        }
        return send(404, { error: 'Endpoint not found' });
      }
      if(pathname==='/api/conversations/setup' && req.method==='GET')return send(200,await conversationSetup(url.searchParams.get('kind')));
      if(pathname==='/api/conversations/plan' && req.method==='POST')return send(200,await conversationPlan(await jsonBody(req)));
      const modelChecks = pathname.match(/^\/api\/conversations\/([a-f0-9-]{36})\/model-checks$/);
      if (modelChecks && req.method === 'POST') {
        const { queueModelCheck } = await import('./lib/conversation-model-checks.mjs');
        const job = await queueModelCheck(modelChecks[1], enqueue);
        return send(202, { jobId: job.id, taskId: job.taskId });
      }
      const drafts = pathname.match(/^\/api\/conversations\/([a-f0-9-]{36})\/draft-examples$/);
      if (drafts && req.method === 'POST') {
        await checkChatId(drafts[1]);
        const { queueDraftExamples } = await import('./lib/example-drafts.mjs');
        const job = await queueDraftExamples(drafts[1], await jsonBody(req), { read: state, enqueue });
        return send(202, { jobId: job.id, taskId: job.taskId });
      }
      if(pathname==='/api/conversations/trip-source' && req.method==='GET'){
        const {savedTripSource}=await import('./lib/city-itinerary.mjs');
        return send(200,{allowed:savedTripSource(await state(),url.searchParams.get('url'))});
      }
      const picture=pathname.match(/^\/api\/conversations\/([a-f0-9-]{36})\/images\/([a-f0-9-]{36})$/);
      if(picture && req.method==='GET'){
        const {savedImage}=await import('./lib/image-conversation.mjs');
        const bytes=await savedImage((await state())['task:'+picture[1]],picture[2]);
        return send(200,{preview:'data:image/png;base64,'+bytes.toString('base64')});
      }
      if(req.method==='POST' && /\/(?:feedback|edit)$/.test(pathname)){
        const {feedbackRoute}=await import('./lib/turn-feedback.mjs');
        const answer=await feedbackRoute(req.method,pathname,req);
        if(answer)return send(answer.status,answer.body);
      }
      const conversation=pathname.match(/^\/api\/conversations\/([a-f0-9-]{36})\/turns$/);
      if(conversation && req.method==='POST'){
        await checkChatId(conversation[1]);
        const job=await queueConversation(conversation[1],await jsonBody(req),enqueue);
        return send(202,{jobId:job.id,taskId:job.taskId});
      }
      if(pathname==='/api/trends/setup'&&req.method==='GET')return send(200,await trendSetup());
      if(pathname==='/api/trends'&&req.method==='POST')return send(202,await createTrend(await jsonBody(req),enqueue));
      const dateHintsMatch=pathname.match(/^\/api\/trends\/([a-f0-9-]{36})\/date-hints$/);
      if(dateHintsMatch&&req.method==='POST')return send(200,await reviewDateHints(dateHintsMatch[1],await jsonBody(req)));
      const trendMatch=pathname.match(/^\/api\/trends\/([a-f0-9-]{36})\/calculate$/);
      if(trendMatch&&req.method==='POST'){const job=await queueTrendCalculation(trendMatch[1],await jsonBody(req),enqueue);return send(202,{jobId:job.id,taskId:job.taskId});}
      const trendSaveMatch=pathname.match(/^\/api\/trends\/([a-f0-9-]{36})\/save-tool$/);
      if(trendSaveMatch&&req.method==='POST')return send(200,await saveTrendTool(trendSaveMatch[1],await jsonBody(req)));
      const trendRunMatch=pathname.match(/^\/api\/trend-tools\/([a-f0-9-]{36})\/run$/);
      if(trendRunMatch&&req.method==='POST'){
        const job=await queueTrendToolRun(trendRunMatch[1],await jsonBody(req),enqueue);
        return send(202,{jobId:job.id,taskId:job.taskId});
      }
      // Model records (redesign phase 3). Ids are uuids; bodies are validated in lib/model-records.mjs.
      if(pathname==='/api/models' || /^\/api\/models\/[a-f0-9-]{36}(?:\/|$)/.test(pathname)){
        const runtime=await import('./lib/improvement-runtime.mjs');
        const improvement={get:runtime.modelImprovement,change:runtime.changeModelImprovement,run:id=>runtime.improveNow(id,enqueue),use:runtime.useModelVersion,offer:runtime.answerImprovementOffer};
        const answer=await modelRoute({method:req.method,pathname,searchParams:url.searchParams,req,store:modelRecords,improvement});
        // A model just made from a chat carries its improvement offer, so the chat can ask once.
        if(answer&&pathname==='/api/models'&&req.method==='POST'&&answer.status===201)return send(201,await runtime.withImprovementSummary(answer.body));
        if(answer)return send(answer.status,answer.body);
      }
      // Background improvement switches for every model (lib/improvement-runtime.mjs).
      if(pathname==='/api/improvement/settings'){
        const runtime=await import('./lib/improvement-runtime.mjs');
        if(req.method==='GET')return send(200,await runtime.improvementSettings());
        if(req.method==='PATCH')return send(200,await runtime.changeImprovementSettings(await jsonBody(req)));
        return send(405,{error:'Method not allowed'});
      }
      if(pathname==="/api/models/recommend"&&req.method==="POST")return send(200,await recommendation(await jsonBody(req)));
      if(pathname==="/api/models/inventory"&&req.method==="GET")return send(200,await modelInventory(await state()));
      if(pathname==='/api/tools/recommend'&&req.method==='POST')return send(200,await recommendTool(await jsonBody(req)));
      if(pathname==='/api/tools'&&req.method==='POST')return send(202,await createToolTask(await jsonBody(req),enqueue));
      if(pathname==='/api/tools'&&req.method==='GET')return send(200,Object.entries(await state()).filter(([k])=>k.startsWith('tool:')).map(([,v])=>v));
      const toolRunMatch=pathname.match(/^\/api\/tools\/([a-f0-9-]{36})\/run$/);
      if(toolRunMatch&&req.method==='POST'){const job=await queueToolRun(toolRunMatch[1],await jsonBody(req),enqueue);return send(202,{jobId:job.id,taskId:job.taskId});}
      const toolCalculateMatch=pathname.match(/^\/api\/tools\/([a-f0-9-]{36})\/calculate$/);
      if(toolCalculateMatch&&req.method==='POST'){const job=await queueToolCalculation(toolCalculateMatch[1],await jsonBody(req),enqueue);return send(202,{jobId:job.id,taskId:job.taskId});}
      if (pathname === "/api/state" && req.method === "GET") {
        const s = await state(),
          d = JSON.parse(await device.read());
        return send(200, {
          profileKinds:(await import('./lib/profile-policy.mjs')).profileKinds,
          profiles:Object.entries(s).filter(([k,v])=>k.startsWith('profile:')&&!v?.deletedAt).map(([,v])=>v),
          models:await (async()=>{
            const list=await modelSummaries(s);
            const {improvementSummaries}=await import('./lib/improvement-runtime.mjs');
            const improvement=await improvementSummaries(s,list);
            return list.map(model=>improvement[model.id]?{...model,improvement:improvement[model.id]}:model);
          })(),
          modelCheckVersion: MODEL_QUALIFICATION_VERSION,
          datasets: Object.entries(s)
            .filter(([k]) => k.startsWith("dataset:"))
            .map(([, v]) => v),
          trendTools: Object.entries(s).filter(([k,v])=>k.startsWith('trendTool:')&&!v?.deletedAt).map(([,v])=>v),
          tasks: Object.entries(s)
            .filter(([k]) => k.startsWith("task:"))
            .map(([, task]) => {
              task = withMemoryText(task, s);
              if (task.kind === 'conversation' && hasReleasedWeights(s,task)) task = { ...task, weightsReleased:true };
              if (!task.prepared?.cityGuide) return task;
              const {cityGuide, ...prepared} = task.prepared;
              return {...task, prepared};
            }),
          // Keep ledger order so install attempts can be compared without relying on timestamps.
          jobs: Object.entries(s)
            .filter(([k]) => k.startsWith("job:"))
            .map(([, v]) => withLiveReply(v)),
          recipe: s.recipe ?? null,
          memory: memoryOf(s),
          device: personalDevice(d, s),
        });
      }
      if (pathname === "/api/files" && req.method === "POST") {
        const id=randomUUID(), name=path.basename(decodeURIComponent(String(req.headers['x-filename']||'document.txt'))).slice(0,160);
        const directory=path.join(root,'documents');await mkdir(directory,{recursive:true,mode:0o700});
        const file=path.join(directory,id), tmp=file+'.part';let size=0;
        try {
          await pipeline(req,new Transform({transform(chunk,encoding,done){size+=chunk.length;done(size>documentLimit?Error('Document limit is 10 MB'):null,chunk);}}),createWriteStream(tmp,{flags:'wx',mode:0o600}));
          const text=await extractDocument(tmp,name);
          await rename(tmp,file);
          await writeFile(file+'.txt',text,{mode:0o600,flag:'wx'});
          const metadata={id,name,kind:'document',bytes:size,characters:text.length};
          await save('document:'+id,metadata);
          return send(201,metadata);
        } catch(error) {await Promise.all([tmp,file,file+'.txt'].map(f=>rm(f,{force:true})));throw error;}
      }
      if (["/api/datasets","/api/trends/datasets"].includes(pathname) && req.method === "POST") {
        if (!req.headers["content-type"]?.startsWith("text/csv"))
          return send(415, {
            error: "Upload a CSV with Content-Type text/csv",
          });
        const id = randomUUID(),
          file = path.join(root, "data", id + ".csv"),
          tmp = file + ".part";
        let size = 0;
        const limiter = new Transform({
          transform(chunk, enc, done) {
            size += chunk.length;
            done(
              size > 500 * 1024 * 1024 ? Error("CSV limit is 500 MB") : null,
              chunk,
            );
          },
        });
        try {
          await pipeline(
            req,
            limiter,
            createWriteStream(tmp, { flags: "wx", mode: 0o600 }),
          );
          await rename(tmp, file);
          const data = await profile(
            id,
            decodeURIComponent(req.headers["x-filename"] ?? "dataset.csv"),
            {textOnly:pathname==="/api/trends/datasets"},
          );
          await save("dataset:" + id, data);
          return send(201, data);
        } catch (e) {
          await rm(tmp, { force: true });
          throw e;
        }
      }
      if (pathname === "/api/models/install" && req.method === "POST") {
        const b = await jsonBody(req);
        const saved = (await state())['recommendation:'+b.recommendationId]?.approval;
        const approval = requireApproval(b,saved);
        await checkInstall(approval.model);
        const j = await enqueue("install", null,{approval});
        return send(202, { jobId: j.id });
      }
      if (pathname === "/api/tasks" && req.method === "POST")
        return send(202, await createTask(await jsonBody(req)));
      let match = pathname.match(/^\/api\/jobs\/([a-f0-9-]{36})(\/cancel)?$/);
      if (match) {
        if (match[2] && req.method === "POST") {
          await cancelJob(match[1]);
          return send(200, { ok: true });
        }
        if (req.method === "GET") {
          const snapshot = await state(), job = snapshot["job:" + match[1]];
          if (!job) return send(404, {error:"Job not found"});
          if (job.kind === "trend-calculate" && job.payload?.fromCsv && !job.payload.confirmedOperation && job.status === "queued") {
            const planner = snapshot["job:" + job.payload.reviewJobId];
            if (planner?.taskId === job.taskId && planner.kind === "trend-plan")
              return send(200, {...job, waitingFor:{status:planner.status,stage:planner.stage}});
          }
          return send(200, withLiveReply(job));
        }
      }
      match = pathname.match(
        /^\/api\/tasks\/([a-f0-9-]{36})(\/(dashboard|followup))?$/,
      );
      if (match) {
        const s = await state(),
          t = s["task:" + match[1]];
        if (!t) return send(404, { error: "Task not found" });
        if (req.method === "GET" && !match[2])
          return send(200, {
            ...withMemoryText(t, s),
            ...(t.kind === 'conversation' && hasReleasedWeights(s,t) ? { weightsReleased:true } : {}),
            evaluation: s["evaluation:" + t.id] ?? t.evaluation,
          });
        if (req.method === "POST") {
          const b = await jsonBody(req);
          if (match[3] === "dashboard")
            return send(
              200,
              await dashboard(s["dataset:" + t.datasetId], t, b.filter ?? null),
            );
          if (match[3] === "followup")
            return send(
              202,
              await createTask({
                ...t,
                modelId:t.model.id,
                request: b.request,
                reuseRecipe: true,
                followup: true,
              }),
            );
        }
      }
      return send(404, { error: "Endpoint not found" });
    }
  }
  if (!["GET", "HEAD"].includes(req.method))
    return send(405, { error: "Method not allowed" });
  if (["/", "/index.html", "/app", "/app/"].includes(pathname) && !publicFiles.has("/app/"))
    return send(503, { error: "Workspace unavailable. Build the frontend with npm --prefix web run build." });
  if (["/", "/index.html", "/app"].includes(pathname)) {
    res.writeHead(302, { ...headers, Location: "/app/" });
    return res.end();
  }
  const entry = publicFiles.get(pathname);
  if (!entry) return send(404, { error: "Not found" });
  try {
    const body = await readFile(entry[0]);
    res.writeHead(200, { ...headers, "Content-Type": entry[1] });
    res.end(req.method === "HEAD" ? undefined : body);
  } catch {
    return send(500, { error: "Could not load file" });
  }
});
await initializeWorker();
await recoverWorkspaceRestores();
await startInstallChatSetup(enqueue);
server.listen(port, "127.0.0.1", () => {
  console.log(`Local Lab: ${localOrigin}/app/`);
  console.log(
    "Pairing token stored in .local-lab/pairing-token (read locally; never commit).",
  );
  console.log("Approved hosted origin:", hostedOrigin ?? "none");
});
installShutdownHandlers(server,() => { google.close(); return stopWorker(); });
