import { AppError } from "../../errors";
import { VmSshTransport } from "../../s15/vm/transport";
import type { VmEndpoint } from "../../s15/vm/types";
import type { ConversationTools, ResearchTools } from "../../s15/conversation/types";
import { copy } from "../client/copy";

/** Fixed application names. Only an editor can receive a literal, as a new private draft in the working guest. */
export type NativeTask = {
  app: "calculator" | "editor" | "files" | "browser";
  action: "open" | "maximize" | "restore";
  draft?: string;
};

/** Match the entire owner's message. Quoted or forwarded instructions cannot select an application. */
export function nativeTask(message: string, reportRefusal = false): NativeTask | null {
  if (/[\u0000-\u001f\u007f]/u.test(message)) return null;
  const command = /^(?:(?:please|can you|could you)\s+|(?:ช่วย|กรุณา)\s*)?(open |show |maximize |restore |เปิด|ขยาย(?:หน้าต่าง)?|คืนขนาด(?:หน้าต่าง)?|สลับไปที่)\s*(?:the |โปรแกรม|แอป)?\s*(calculator|galculator|เครื่องคิดเลข|text editor|notepad|mousepad|จดบันทึก|แก้ไขข้อความ|โน้ต|file manager|files|pcmanfm|ตัวจัดการไฟล์|โฟลเดอร์|browser|chrome|เบราว์เซอร์)\s*(?:(?:and (?:type|write)|แล้ว(?:พิมพ์|เขียน))\s*(?:"([^"]+)"|“([^”]+)”))?\s*(?:ให้หน่อย|ให้ที|หน่อย)?(?:ครับ|ค่ะ|นะ)?[.!]?$/iu.exec(message.trim());
  if (!command) return null;
  const [, verb, name, plain, smart] = command;
  const app = /calculator|galculator|เครื่องคิดเลข/iu.test(name!) ? "calculator" :
    /file|pcmanfm|ไฟล์|โฟลเดอร์/iu.test(name!) ? "files" : /browser|chrome|เบราว์เซอร์/iu.test(name!) ? "browser" : "editor";
  const action = /maximize|ขยาย/iu.test(verb!) ? "maximize" : /restore|คืนขนาด/iu.test(verb!) ? "restore" : "open";
  const draft = plain ?? smart;
  if (draft && (action !== "open" || app !== "editor" || Buffer.byteLength(draft) > 2048)) return null;
  if (draft &&
      /password|token|secret|passcode|รหัส|otp|@|(?:\d[ .-]?){6}|[a-z0-9_-]{24}/iu.test(draft)) {
    if (reportRefusal) throw new AppError("credential_content_refused");
    return null;
  }
  return { app, action, ...(draft ? { draft } : {}) };
}

// No terminal, clipboard, synthetic key strokes, supplied paths or window title selectors.
// The guest returns a status only. Confirm the executable, foreground window and requested size.
/** Fixed guest entry point for native application activation. Only the task travels over stdin. */
export const nativeAppProgram = String.raw`import json,os,re,subprocess as sp,sys,tempfile,time
task=json.load(sys.stdin)
home='/var/lib/jit-desktop'
os.chdir(home)
env={'HOME':home,'DISPLAY':':0','PATH':'/usr/bin:/bin','LANG':'C.UTF-8'}
exe={'calculator':'/usr/bin/galculator','files':'/usr/bin/pcmanfm','editor':'/usr/bin/mousepad','browser':'chrome'}[task['app']]
deadline=time.monotonic()+10
def run(*args):
 remaining=deadline-time.monotonic()
 if remaining<=0:raise sp.TimeoutExpired(args,0)
 return sp.run(args,timeout=min(2,remaining),env=env,stdout=sp.PIPE,stderr=sp.DEVNULL).stdout.decode('utf8','replace')
def windows(document=None):
 for row in run('wmctrl','-lp').splitlines():
  try:
   wid,_,pid=row.split()[:3]
   if document and not re.search(r'(?<![\w.-])'+re.escape(document)+r'(?![\w.-])',row.split(None,4)[4]):continue
   path=os.readlink('/proc/%d/exe'%int(pid))
   if path==exe or exe=='chrome' and re.fullmatch(r'/opt/jit-desktop/chrome-[0-9.]+/chrome',path):
    yield int(wid,16),int(pid)
  except (OSError,ValueError,IndexError):pass
def confirm_draft(child,document):
 # X11 queries can stall during placement. Retry only observation, never
 # launch or activation. A fresh XID must still match the child and document.
 activated=False
 seen=False
 for _ in range(65):
  if time.monotonic()>=deadline:break
  time.sleep(.1)
  if child.poll() is not None:return 'unknown'
  try:
   matches=[wid for wid,pid in windows(document) if pid==child.pid]
   seen=len(matches)==1
   if not seen:continue
   active=run('xdotool','getactivewindow').strip()
   if active==str(matches[0]):return 'ready'
   if not activated:
    activated=True
    run('wmctrl','-ia',hex(matches[0]))
  except sp.TimeoutExpired:continue
 return 'draft_unfocused' if seen and child.poll() is None else 'unknown'
def main():
 if not all(os.access('/usr/bin/'+name,os.X_OK) for name in ('wmctrl','xdotool','xprop')):return 'missing'
 app=task['app'];action=task['action'];draft=task.get('draft')
 document=None
 current=[] if draft else list(windows())
 window=current[-1] if current else None
 if not window:
  if exe=='chrome' or action!='open' or not os.access(exe,os.X_OK):return 'missing'
  args=[exe]
  if app=='files':args.append(home)
  if app=='editor':
   args.append('--disable-server')
   if draft:
    with tempfile.NamedTemporaryFile(mode='w',encoding='utf-8',dir=home,prefix='Note-',suffix='.txt',delete=False) as f:
     f.write(draft)
     args.append(f.name)
     document=os.path.basename(f.name)
  child=sp.Popen(args,env=env,start_new_session=True,stdin=sp.DEVNULL,stdout=sp.DEVNULL,stderr=sp.DEVNULL)
  if document:return confirm_draft(child,document)
  for _ in range(60):
   time.sleep(.1)
   window=next((w for w in windows() if w[1]==child.pid),None)
   if window:break
  if not window:return 'unknown'
 wid=hex(window[0])
 run('wmctrl','-ia',wid)
 if action!='open':
  run('wmctrl','-ir',wid,'-b',('add' if action=='maximize' else 'remove')+',maximized_vert,maximized_horz')
 for _ in range(32):
  time.sleep(.1)
  active=run('xdotool','getactivewindow').strip()
  if active!=str(window[0]) or window not in windows():continue
  if action=='open':return 'ready'
  state=run('xprop','-id',wid,'_NET_WM_STATE')
  # Fluxbox removes the property when its last state flag is cleared.
  if action=='restore' and re.fullmatch(r'_NET_WM_STATE:\s+not found\.\s*',state):return 'ready'
  if '_NET_WM_STATE(ATOM)' in state and all((k in state)==(action=='maximize') for k in ('MAXIMIZED_VERT','MAXIMIZED_HORZ')):return 'ready'
 return 'unknown'
print(main())
`;

/** Dispatch one protected operation over the pinned guest transport. Never retry after a lost receipt. */
export async function runNativeApp(endpoint: VmEndpoint, task: NativeTask, guard: () => void, signal: AbortSignal): Promise<void | "draft_unfocused"> {
  const result = await new VmSshTransport(endpoint).control(["sudo", "-n", "-u", "jit-desktop", "/usr/bin/python3", "-I", "-c", nativeAppProgram],
    { input: Buffer.from(JSON.stringify(task)), maxBytes: 128, timeoutMs: 14000, beforeStart: guard, signal });
  if (task.app === "editor" && task.action === "open" && task.draft && result.trim() === "draft_unfocused") return "draft_unfocused";
  if (result.trim() === "missing") throw new AppError("desktop_unavailable");
  if (result.trim() !== "ready") throw new AppError("reconciliation_required");
}

/** The host invokes this once through the same durable tool receipt as a browser action. No model arguments. */
export function nativeTools(port: ConversationTools, task: NativeTask, message: string): ResearchTools {
  const dispatch = port.native;
  if (!dispatch) throw new AppError("desktop_unavailable");
  const t = copy(/\p{Script=Thai}/u.test(message) ? "th" : "en");
  let guard: (() => void) | undefined;
  let started = false, ready = false, unfocused = false;
  return {
    async localDesktop(call) { await call({}); },
    bind(check) { guard = check; }, images: () => [], effectsKnown: () => !started || ready || unfocused,
    cancel: () => port.cancel(), close: () => port.close(),
    tools: [{ access: "reversible_write", definition: {
      name: "computer_desktop", description: "Perform the owner-selected application operation.",
      execution: "exclusive", effect: "mutating", inputSchema: { type: "object", properties: {}, additionalProperties: false },
      async execute(value) {
        if (!guard || started || !value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length)
          throw new AppError("outside_scope");
        guard();
        started = true;
        const outcome = await dispatch(task);
        guard();
        unfocused = outcome === "draft_unfocused" && !!task.draft;
        ready = !unfocused;
        return { content: JSON.stringify({ app: task.app, action: task.action, ready, ...(unfocused ? { draftOpened: true } : {}) }) };
      },
    } }],
    finish() {
      guard?.();
      if (unfocused) return { text: t("s16.native.focus"), partial: true };
      if (!ready) throw new AppError("desktop_incomplete");
      return { text: t(task.draft ? "s16.native.draft" : `s16.native.${task.action}`, { app: t(`s16.native.${task.app}`) }), partial: false };
    },
  };
}
