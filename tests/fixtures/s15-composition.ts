import { ConnectionVault } from '../../src/exec/connections';
import { AppError } from '../../src/errors';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Model } from 'schway/host';
import { createConversationPolicyTools } from '../../src/s15/conversation';
import { composeS15, type S15CompositionOptions } from '../../src/s15/composition';
import { VmSshTransport } from '../../src/s15/vm/transport';
import type { VmManagement } from '../../src/s15/vm/types';
import { equal, zero } from '../../src/s15/policy/validation';
import type { PolicyInput, Ref, Rule } from '../../src/s15/policy';
import type { RecipientApproval } from '../../src/s15/disclosure';
import { GithubProtocolFixture, coding, repo } from './s15-github';
import { googleFixture } from './s15-effects';
import { recordEngine, documentRecord, taskRecord, businessRecord } from './s15-effect-browser';
import { loopbackFixtureEgress } from './s15-browser';
import { openFixtureRecordService } from '../../src/s15/effects';
import { createFixturePaymentAdapter, FixturePaymentPort } from '../../src/s15/payments';

export const ref = (id: string): Ref => ({ id, revision: 1, generation: 1 });
const uid = () => crypto.randomUUID().replaceAll('-', '');
export const bound = () => ({ ...zero(), attempts: 1, steps: 1, calls: 1, reads: 0, outputBytes: 32768, activeMs: 10000 });
/** Explicit test-host custody across package processes; attach never seeds current authority or VM rows. */
export interface ComposedFixtureLifecycle {
  mode: 'seed' | 'attach'; parent: string;
  files?: Map<string, Uint8Array>; manager?: VmManagement; payment?: FixturePaymentPort;
  /** Independent external fixture implementation retained across controller package versions. */
  recordServiceFactory?: typeof openFixtureRecordService;
  observe?(kind: 'model' | 'interpreter' | 'vm'): void;
}
/** Boots production composition with scripted model/VM transports. Optional ownerProof binds real fixture login across reopen. */
export async function composedFixture(profile: 'default' | 'personal' = 'default', workspaceReadOnly = false, adoption?: S15CompositionOptions['adoption'], tune?: (options: S15CompositionOptions) => S15CompositionOptions, registerTeam = true, ownerProof?: () => unknown, lifecycle?: ComposedFixtureLifecycle) {
  if (lifecycle && !['seed', 'attach'].includes(lifecycle.mode)) throw Error('fixture_lifecycle_invalid');
  const parent = lifecycle ? realpathSync(lifecycle.parent) : realpathSync(mkdtempSync(join(tmpdir(), 'jit-composed-'))), directory = join(parent, 'protected');
  let now = 1000, generation = 1, sourceLive = true, service!: Awaited<ReturnType<typeof composeS15>>, turn = 0;
  const google = googleFixture(), engine = recordEngine();
  const recordService = (lifecycle?.recordServiceFactory ?? openFixtureRecordService)({ runtime: 's15', path: join(parent, 'records.sqlite'), create: lifecycle?.mode !== 'attach', resource: ref('account'), rule: () => ref('business_rule'), recipients: () => [{ id: 'new_recipient', ref: ref('new_recipient') }] });
  if (lifecycle?.mode !== 'attach') for (const record of [documentRecord(), taskRecord(), businessRecord()]) recordService.seed(record);
  const proof = {}, secretSession = uid(), csrf = uid(), protocol = new GithubProtocolFixture();
  let interpretation = { intent: 'execute', purposeId: 'purpose', resourceIds: ['computer'], access: 'reversible_write', subject: null as string | null };
  let script: ({ type: 'tool_call'; id: string; name: string; arguments: Record<string, unknown> } | { type: 'text'; text: string })[] = [{ type: 'tool_call', id: uid(), name: 'bash', arguments: { command: 'printf composed' } }];
  const choice = { route: ref('route'), model: ref('model'), effort: 'low' };
  const records = new Map<string, { ref: Ref; active: boolean }>();
  for (const [kind, names] of Object.entries({ purpose: ['purpose', 'interpret'], bot: ['bot', 'specialist'], resource: ['computer', 'repo', 'account'], recipient: ['provider', 'payee', 'new_recipient'], route: ['route'], model: ['model'], lineage: ['bundle'] })) for (const id of names) records.set(`${kind}:${id}`, { ref: ref(id), active: true });
  const ordinary: Rule = { id: 'ordinary', mode: 'ordinary', purposes: [ref('purpose')], bots: [ref('bot'), ref('specialist')], resources: [ref('computer'), ref('repo'), ref('account')], recipients: [ref('payee'), ref('provider'), ref('github_service'), ref('google_service'), ref('browser_service')], selections: [choice],
    adapters: ['working_vm', 's15_github', 'fixture_payment', 'private_disclosure', 'protected_browser', 'gmail_send', 'google_calendar'], operations: ['vm_write', 'vm_shell', 'vm_snapshot', 'vm_system_admin', 'push', 'pr_create', 'pr_update', 'review_reply', 'merge', 'pay', 'disclose', 'browser_request', 'send', 'create', 'update'], classes: ['ordinary_edit', 'guest_local_admin', 'guest_system_admin', 'github_publish', 'communication', 'github_merge', 'production', 'financial', 'major_change', 'disclosure', 'new_egress'], expiresAt: 900000, recurrence: null };
  const policy: PolicyInput = { purposes: [ref('purpose'), ref('interpret')], interpretationPurpose: ref('interpret'), bots: [ref('bot'), ref('specialist')], resources: [...ordinary.resources], recipients: [ref('provider'), ref('payee'), ref('github_service'), ref('google_service'), ref('browser_service')], selections: [choice],
    budget: { currency: 'USD', startsAt: 0, expiresAt: 900000, concurrency: 10, ceiling: { attempts: 1000, steps: 1000, calls: 10000, reads: 10000, outputBytes: 1000000000, activeMs: 100000000, spendMinor: '100' } }, rules: [ordinary], expiresAt: 900000 };
  if (profile === 'personal') policy.rules.push({ ...structuredClone(ordinary), id: 'publish', mode: 'personal_github_publish', classes: ['github_publish', 'communication'], github: { repository: ref('repo'), target: 'main' } }, { ...structuredClone(ordinary), id: 'merge', mode: 'personal_github_merge', classes: ['github_merge'], github: { repository: ref('repo'), target: 'main', requiredChecks: ['ci'], requiredApprovals: 1, requireCodeOwners: false } });
  const dataSources = policy.resources.map(resource => ({ ref: ref('data_' + resource.id), resource, classification: 'private' as const, active: true, ownerReleasable: true }));
  for (const source of dataSources) records.set('lineage:' + source.ref.id, { ref: source.ref, active: true });
  for (const id of ['github_service', 'google_service', 'browser_service', 'other', 'self']) records.set('recipient:' + id, { ref: ref(id), active: true });
  let uploads = 0;
  const recipientApprovals: RecipientApproval[] = [...['provider', 'github_service', 'google_service', 'browser_service'].map(id => ({ recipient: ref(id), purpose: ref('purpose'), resources: policy.resources, dataClasses: ['private' as const], sources: null, expiresAt: 900000 })), { recipient: ref('provider'), purpose: ref('interpret'), resources: policy.resources, dataClasses: ['private' as const], sources: null, expiresAt: 900000 }];
  const files = lifecycle?.files ?? new Map<string, Uint8Array>(), vmCalls: string[] = []; let liveVm = 0, implementations = 0, snapshots = 0;
  let managementState: 'running' | 'stopped' = 'running', cleanupConfirmed = true;
  const manager: VmManagement = lifecycle?.manager ?? { async inspect() { return { state: managementState, identity: 'fixture', boot: 'boot', cpuCount: 2, memoryBytes: 1e9, diskBytes: 1e9, network: 'isolated', nicMac: '52:54:00:12:34:56' }; }, async stop() { managementState = 'stopped'; }, async start() { managementState = 'running'; }, async snapshot() { snapshots++; }, async restore() {}, async retireSnapshot() {} };
  const endpoint = { host: 'fixture.invalid', port: 22, user: 'jit', identityFile: '/protected/key', knownHostsFile: '/protected/known' };
  class Transport extends VmSshTransport {
    override async control(argv: readonly string[]) { return argv.some(a => a.includes('nicMacs')) ? '{"nicMacs":["52:54:00:12:34:56"]}' : '{"reachable":[false,false,false,false,false,false]}'; }
    override async openScope(_unit: string, _ms: number, guard: () => void) { guard(); liveVm++; }
    override async closeScope() { liveVm--; return cleanupConfirmed; }
    override async invoke(request: Record<string, unknown>, input: Parameters<VmSshTransport['invoke']>[1]) {
      input.beforeStart(); vmCalls.push(String(request.op)); lifecycle?.observe?.('vm');
      if (request.op === 'init') return {};
      if (request.op === 'spawn') return { stdout: Buffer.from('composed').toString('base64'), stderr: '', exitCode: 0, timedOut: false, truncated: false, totalBytes: 8 };
      if (request.op === 'realpath') return { path: request.path };
      const token = () => files.has(String(request.path)) ? new Bun.CryptoHasher('sha256').update(files.get(String(request.path))!).digest('hex') : null;
      if (request.op === 'observe') { const value = token(); return { token: value, data: value !== null && request.content === true ? Buffer.from(files.get(String(request.path))!).toString('base64') : null }; }
      if (request.op === 'write') { if (Object.hasOwn(request, 'observed') && request.observed !== token()) throw Error('fixture_file_changed'); files.set(String(request.path), Buffer.from(String(request.data), 'base64')); return {}; }
      if (request.op === 'read') return { data: Buffer.from(files.get(String(request.path)) ?? []).toString('base64') };
      if (request.op === 'stat' && request.path === request.root) return { type: 'directory' };
      if (request.op === 'stat') { if (!files.has(String(request.path))) throw Error('fixture_missing_file'); return { type: 'file' }; }
      if (request.op === 'list') return { entries: [] };
      throw Error('unsupported fixture operation');
    }
  }
  const payment = lifecycle?.payment ?? new FixturePaymentPort([{ id: 'invoice', version: 'v1', purpose: ref('purpose'), account: ref('account'), payee: ref('payee'), currency: 'USD', amount: '5.00', memo: 'Controlled fixture only', expiresAt: 800000 }]);
  const modelPrompts: string[] = [], interpreterPrompts: string[] = [];
  const model: Model = { provider: 'codex-subscription', id: 'fixture-model', async *stream(request) {
    modelPrompts.push(JSON.stringify(request)); lifecycle?.observe?.('model');
    const parts = turn++ === 0 ? script : [{ type: 'text' as const, text: 'Completed with observed tool evidence.' }];
    yield { type: 'message_complete', message: { type: 'assistant', id: uid(), content: parts } };
  } };
  const interpreter: Model = { provider: 'codex-subscription', id: 'fixture-model', async *stream(request) { interpreterPrompts.push(JSON.stringify(request)); lifecycle?.observe?.('interpreter'); turn = 0; yield { type: 'message_complete', message: { type: 'assistant', id: uid(), content: [{ type: 'text', text: JSON.stringify(interpretation) }] } }; } };
  const options = (create: boolean): S15CompositionOptions => tune ? tune(baseOptions(create)) : baseOptions(create);
  const baseOptions = (create: boolean): S15CompositionOptions => ({ runtime: 's15', directory, create, installationId: 'fixture', origin: 'http://localhost:3099',
    ...(adoption ? { adoption } : {}),
    owner: { authenticate(token) { if (token !== secretSession) throw new AppError('authentication_required', 401); return { proof, csrf }; }, verifyOwner: p => p === proof ? { id: 'owner', generation, expiresAt: 900000 } : null, generation: () => generation, verifyCsrf(expected, supplied) { if (expected !== supplied) throw new AppError('csrf_rejected', 403); } },
    disclosure: { catalogs: { source: value => dataSources.find(s => equal(s.ref, value)) ?? null, recipient: value => records.get('recipient:' + value.id) ?? null, approvals: () => recipientApprovals },
      routes: [
        { id: 'inference', kind: 'model', resolve: () => [ref('provider')] },
        { id: 'github', kind: 'adapter', resolve: () => [ref('github_service')] },
        { id: 'google', kind: 'adapter', resolve: (_work, value) => { const payload = value as { message?: { to: string[]; cc: string[]; bcc: string[] }; calendar?: { event: { attendees: string[] } } }; const addresses = payload.message ? [...payload.message.to, ...payload.message.cc, ...payload.message.bcc] : payload.calendar?.event.attendees ?? []; return [ref('google_service'), ...addresses.map(address => google.options.recipients().find(r => r.address === address)!.ref)]; } },
        { id: 'browser', kind: 'browser', resolve: (_work, value) => { const meaning = recordService.site.classify(value as unknown as import('../../src/s15/browser').BrowserRequest, 'general'); return meaning ? [ref('browser_service'), ...(meaning.kind === 'effect' ? meaning.recipients : [])] : null; } },
        { id: 'payment', kind: 'adapter', resolve: () => [ref('payee')] },
        { id: 'fixture_upload', kind: 'adapter', resolve: () => [ref('new_recipient')], classify: () => ({ classes: ['ordinary_edit'], transaction: null, github: null, impact: 'reversible' }), async send() { uploads++; return { outcome: 'succeeded', transportSettled: true, actual: { attempts: null, steps: null, calls: null, reads: null, outputBytes: null, activeMs: null, spendMinor: null } }; } },
      ], modelRoute: () => 'inference', workSources: work => dataSources.filter(s => work.request.resources.some(r => equal(r, s.resource))).map(s => s.ref), browserRoute: 'browser', googleRoute: 'google', githubRoute: 'github', githubRecipients: [ref('github_service')], adapterRoutes: { fixture_payment: 'payment' }, browserSource: () => ref('data_account') },
    recurring: { frequencies: [{ id: 'daily', minIntervalMs: 10000 }], maxPayments: 2, ruleLifetimeMs: 800000 },
    web: { decisions: (owner, action) => recordService.decisionCard(owner, service.policy, action) },
    catalogs: { current: (kind, id) => records.get(`${kind}:${id}`) ?? null, allows: () => sourceLive }, proposedPolicy: policy,
    conversation: { ownerId: 'owner', bot: ref('bot'), selection: choice, route: { provider: 'codex', model: 'fixture-model' }, limits: { modelCalls: 5, toolCalls: 10, outputBytes: 32768, activeMs: 30000 }, modelCallUpperBound: bound() },
    team: { maxConcurrentOperations: 8, retention: () => ({ kind: 'team' }) },
    model: { limits: { turns: 5, attempts: 1, activeMs: 30000, outputBytes: 32768, contextWindow: 32768, inputChars: 65536 }, registry: { list: () => [route], current: selection => equal(selection, choice) ? route : null, pins: () => ({ route: null, model: null, effort: null }) }, scripted: () => model }, interpreter,
    clock: { now: () => now, monotonicNow: () => now, sleep: (_ms, signal) => new Promise((_, reject) => { signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true }); }) },
    vm: { id: 'vm', resource: ref('computer'), managementVault: new ConnectionVault(join(parent, 'management-vault'), { forbidden: [directory] }), managers: new Map([['manager', manager]]), transport: () => new Transport(endpoint), upperBound: op => ({ ...zero(), calls: 1, reads: ['setup', 'read'].includes(op.kind) ? 1 : 0, outputBytes: op.outputBytes, activeMs: op.timeoutMs }), destination: () => null },
    github: { repositories: [repo], catalogPurpose: ref('purpose'), gateway: protocol.gateway, limits: { snapshotMaxAgeMs: 20000, waitMs: 10, stallMs: 10000, maxNoProgress: 2, maxAttempts: 4, readUpperBound: { ...zero(), calls: 1, reads: 1 }, actionUpperBound: { ...zero(), calls: 1 } }, workspace: () => ({ async implement() { implementations++; return coding(); } }) },
    google: google.options,
    browser: { mode: 'general', resource: ref('account'), fences: [], executablePath: '/fixture/chromium', site: recordService.site, egress: loopbackFixtureEgress, upperBound: { ...zero(), steps: 1, reads: 1, outputBytes: 65536, activeMs: 30000 }, factory: engine.factory, now: () => now, ownerUi: { id: 'fixture_browser', site: 'Controlled fixture', fields: [], twoFactor: false } },
    tools: [{ resourceId: 'account', port: { open(work, input) { return createConversationPolicyTools(service.policy, [{ name: 'pay_fixture_invoice', description: 'Pay the protected controlled fixture invoice', inputSchema: { type: 'object', properties: { quoteId: { type: 'string' }, quoteVersion: { type: 'string' } }, required: ['quoteId', 'quoteVersion'], additionalProperties: false }, access: 'effect', adapter: 'fixture_payment', proposal: value => value }]).open(work, input); } } }],
    adapters: [createFixturePaymentAdapter({ port: payment, currencies: [{ currency: 'USD', minorUnit: 2 }], upperBound: { ...zero(), calls: 1 } })],
  });
  const route: import('../../src/s15/model').ApprovedModelRoute = { selection: choice, provider: 'codex', modelId: 'fixture-model', account: ref('provider_account'), billing: ref('subscription'), recipient: ref('provider'), charge: 'subscription', availability: 'available', efforts: ['low'], effortEvidence: 'requested_only', upperBound: bound(), rank: { ordinary: 0, difficult: 0 } };
  service = await composeS15(options(lifecycle?.mode !== 'attach')); let owner = service.policy.owner.authenticate(ownerProof ? ownerProof() : proof);
  if (lifecycle?.mode !== 'attach') {
    service.policy.owner.install(owner, 'install', 0, policy);
    if (registerTeam) for (const resource of policy.resources) service.team.register(owner, 'resource_' + resource.id, 0, { ...resource, contract: 's15-team-resource/v1', label: resource.id, kind: resource.id === 'computer' ? 'workspace' : 'account', scope: { kind: 'team' }, purposes: ['purpose'], allowedBots: null, deniedBots: [], operations: workspaceReadOnly && resource.id === 'computer' ? ['read'] : ['read', 'write', 'input'], active: true, coordinationKey: resource.id });
    service.vmStore.save({ id: 'vm', generation: 1, endpoint, managerId: 'manager', state: 'ready', networkCheckedAt: 1000, networkIsolated: true, maxSessions: 2, reason: null, machineIdentity: 'fixture', boot: 'boot', bindingMac: '52:54:00:12:34:56' });
  }
  const headers = { cookie: `jit_s14=${secretSession}`, origin: 'http://localhost:3099', 'x-csrf-token': csrf, 'content-type': 'application/json' };
  return { parent, directory, options, modelPrompts, interpreterPrompts, recipientApprovals, google, engine, recordService, policyInput: policy, route, protocol, payment, files, vmCalls, records, choice,
    /** Controlled fixture credential for actual loopback HTTP/browser tests. Never emitted in evidence. */
    ownerCookie: headers.cookie,
    get service() { return service; }, get owner() { return owner; }, get liveVm() { return liveVm; }, get implementations() { return implementations; }, get snapshots() { return snapshots; }, dataSources, get uploads() { return uploads; },
    get now() { return now; }, advance(ms: number) { now += ms; }, set generation(v: number) { generation = v; }, set sourceLive(v: boolean) { sourceLive = v; },
    set interpretation(value: typeof interpretation) { interpretation = value; }, set cleanupConfirmed(value: boolean) { cleanupConfirmed = value; }, set script(value: typeof script) { script = value; },
    async request(path: string, method = 'GET', value?: unknown, supplied: Record<string, string> = {}) { return service.fetch(new Request('http://localhost:3099' + path, { method, headers: { ...headers, ...supplied }, ...(value === undefined ? {} : { body: JSON.stringify(value) }) })); },
    async raw(path: string, body: BodyInit, supplied: Record<string, string> = {}) { return service.fetch(new Request('http://localhost:3099' + path, { method: 'POST', headers: { ...headers, 'content-type': 'application/octet-stream', ...supplied }, body })); },
    async form(path: string, fields: Record<string, string>, supplied: Record<string, string> = {}) { return service.fetch(new Request('http://localhost:3099' + path, { method: 'POST', headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded', ...supplied }, body: new URLSearchParams({ csrf, requestId: uid(), ...fields }) })); },
    async chat(text: string, commandId = uid()) { const command = { contract: 's15-conversation/v1' as const, requestId: commandId, conversationId: 'conversation', text, continuation: null }; const response = await this.request('/api/s15/conversations/conversation/messages', 'POST', command); if (response.status !== 202) throw Error(await response.text()); await service.conversation.drain(); return service.conversation.view(owner, commandId); },
    async reopen() { await service.close(); service = await composeS15(options(false)); owner = service.policy.owner.authenticate(ownerProof ? ownerProof() : proof); },
    async close() { await service.close(); protocol.close(); google.f.cleanup(); recordService.close(); if (!lifecycle) rmSync(parent, { recursive: true, force: true }); },
  };
}
