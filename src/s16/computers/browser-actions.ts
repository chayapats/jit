import { AppError } from "../../errors";

/** Guest positively refused the atomic batch before any input (unlike a lost/uncertain CDP response). */
export class BrowserDispatchRefused extends AppError {}

export type BrowserInput = { kind: "click" | "submit"; target: string; generation: number; tab?: string } | { kind: "type" | "select"; target: string; value: string; generation: number; tab?: string };
export interface BrowserActionFacts { url: string; ref: string; name: string; tag: string; type: string; activation?: { ref: string; name: string; tag: string; type: string; htmlName: string }; formNames: string[]; fields: { name: string; htmlName?: string; value: string }[]; revision: string }
export type HumanBrowserRow = "a" | "b" | "c" | "d" | "e" | "f";
const vocabulary: [HumanBrowserRow, RegExp][] = [
  ["a", /\b(pay|buy|purchase|checkout|order|transfer|subscribe)\b|จ่าย|ชำระ|ซื้อ|สั่งซื้อ|โอน|สมัครสมาชิก/iu],
  ["b", /\bsend\b|ส่งข้อความ|ส่งอีเมล|ส่งเมล/iu],
  ["c", /\b(post|publish|share publicly)\b|โพสต์|เผยแพร่|แชร์สาธารณะ/iu],
  ["d", /\b(deploy|release|promote to production)\b|ดีพลอย|นำขึ้นใช้งานจริง|ปล่อยรุ่น/iu],
  ["e", /\b(delete|remove|cancel account|close account)\b|ลบ|ยกเลิกบัญชี|ปิดบัญชี/iu],
  ["f", /\b(password|account settings|security|permissions)\b|รหัสผ่าน|ตั้งค่าบัญชี|ความปลอดภัย|สิทธิ์/iu],
];
/** ADR 0092 D6: not exec.browser's blanket submit/newline rule. This is a tool heuristic, not a sandbox. */
export function humanBrowserRow(op: BrowserInput, facts: BrowserActionFacts): HumanBrowserRow | null {
  if (op.kind === "type" && !/[\r\n]/u.test(op.value)) return null;
  let path = new URL(facts.url).pathname; try { path = decodeURIComponent(path); } catch { /* literal invalid escape */ }
  const text = [facts.name, facts.activation?.name || "", ...[facts.activation?.htmlName || "", ...facts.formNames].map(n => n.replace(/[_/-]+/gu, " ")), path.replace(/[_/-]+/gu, " ")].join(" ");
  return vocabulary.find(([, pattern]) => pattern.test(text))?.[0] ?? null;
}

/** Fixed page programs. The private node registry carries no selectors or callable handles across the tool boundary. */
export const browserDomHelpers = `
 const secret=e=>['password','file','hidden'].includes((e.getAttribute('type')||'').toLowerCase()) || (e.getAttribute('autocomplete')||'').toLowerCase().split(/\\s+/).includes('one-time-code');
 const excluded='script,style,noscript,input,textarea,select';
 // Missing/invalid states inherit, ultimately from designMode unless a native-button boundary stops it.
 const editState=e=>{const value=e.getAttribute('contenteditable');if(value===null)return null;const state=value.toLowerCase();return state==='false'?false:['','true','plaintext-only'].includes(state)?true:null;};
 const editable=(e,stop=null)=>{for(let n=e;n&&n!==stop;n=n.parentElement){const state=editState(n);if(state!==null)return state;}return !stop&&(document.designMode||"").toLowerCase()==="on";};
 // Only a native button's contents can ignore an editable ancestor, never editable descendants or field values.
 const safeText=(root,button=false)=>{const parts=[];const w=document.createTreeWalker(root,NodeFilter.SHOW_ELEMENT|NodeFilter.SHOW_TEXT);let n=root;
  do{const p=n.nodeType===1?n:n.parentElement;if(!p||p.closest('script,style,noscript,input,textarea,select'))continue;
   if(editable(p,button?root.parentElement:null))continue;
   const s=getComputedStyle(p);if(s.display==='none'||s.visibility==='hidden')continue;
   if(n.nodeType===3)parts.push(n.textContent||'');else if(n.tagName==='IMG')parts.push(n.getAttribute('alt')||'');
  }while((n=w.nextNode()));return parts.join(' ').trim();};
 const heading=e=>e.tagName==='TH'||e.getAttribute('role')==='columnheader';
 const sortDirection=e=>{
  const value=e.closest('th,[role="columnheader"]')?.getAttribute('aria-sort');
  return value==='ascending'||value==='descending'?value:undefined;
 };
 const name=(e,inputButtons=false)=>{const type=(e.getAttribute('type')||'').toLowerCase();const button=e.tagName==='BUTTON'||(e.tagName==='INPUT'&&['submit','button','reset','image'].includes(type));
 if(!button&&editable(e))return '';const labelled=(e.getAttribute('aria-labelledby')||'').split(/\\s+/).filter(Boolean).map(id=>document.getElementById(id)).filter(Boolean).map(n=>safeText(n)).join(' ');
 const labels=Array.from(e.labels||document.querySelectorAll('label')).filter(l=>l.control===e||(e.id&&l.getAttribute('for')===e.id)||l.contains(e)).map(n=>safeText(n)).join(' ');
 const content=(e.tagName==='BUTTON'||e.tagName==='A'||heading(e)||e.getAttribute('role')==='button')?safeText(e,button):(e.tagName==='INPUT'&&type==='image')?(e.getAttribute('alt')||''):(inputButtons&&e.tagName==='INPUT'&&['submit','button','reset'].includes(type))?String(e.value||''):'';
 return [labelled,e.getAttribute('aria-label')||'',labels,content,e.getAttribute('title')||'',e.getAttribute('name')||''].find(value=>value.trim())||'';};
 if(globalThis.__jitComputerNodes?.document!==document)globalThis.__jitComputerNodes={document,nodes:new Map(),ids:new WeakMap()};
 const registry=globalThis.__jitComputerNodes;
 for(const [id,node] of registry.nodes)if(!node.deref()?.isConnected)registry.nodes.delete(id);
 const ref=e=>{let id=registry.ids.get(e);if(!id||!registry.nodes.has(id)){if(registry.nodes.size>=1024)registry.nodes.delete(registry.nodes.keys().next().value);id=crypto.randomUUID();registry.ids.set(e,id);registry.nodes.set(id,new WeakRef(e));}return id;};
 const setValue=(e,value)=>{const set=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),'value')?.set;if(set)set.call(e,value);else e.value=value;};
 // Only native activation/label forwarding, not arbitrary ancestors or page-written listeners.
 const activationContext=e=>{
  // A child still activates its containing button through an intervening label/link (even in invalid HTML).
  const button=e.closest('button,input[type=submit i],input[type=button i],input[type=reset i],input[type=image i]');if(button)return {control:button};
  const n=e.closest('input,select,textarea,a[href],label');if(!n)return {};
  if(n.tagName==='LABEL')return {control:n.control,label:n};
  if(n.tagName==='A')return {control:n};
  return {};};
 const controlFacts=e=>({ref:ref(e),name:name(e,true),sort:sortDirection(e),tag:e.tagName.toLowerCase(),type:(e.getAttribute('type')||'').toLowerCase(),id:e.getAttribute('id'),htmlName:e.getAttribute('name')||'',href:e.getAttribute('href'),target:e.getAttribute('target'),form:e.getAttribute('form'),formaction:e.getAttribute('formaction'),formmethod:e.getAttribute('formmethod'),formtarget:e.getAttribute('formtarget'),formenctype:e.getAttribute('formenctype'),formnovalidate:e.hasAttribute('formnovalidate'),disabled:!!e.disabled,readOnly:!!e.readOnly});
 // Inspection and submit dispatch must share the native owner, including null for unresolved form=.
 const nativeContext=e=>{const {control,label}=activationContext(e);return {control,label,form:control&&'form' in control?control.form:(e.form||e.closest('form'))};};
 const submitControl=e=>{const type=(e.getAttribute('type')||'').toLowerCase();return e.tagName==='BUTTON'?!['button','reset'].includes(type):e.tagName==='INPUT'&&['submit','image'].includes(type);};
 // Conflicting label submitters are ambiguous across Chromium versions, even inside a submit button.
 const unreviewedLabelClick=e=>{const {control}=activationContext(e);if(!control||!['BUTTON','INPUT'].includes(control.tagName))return false;
  const label=e.closest('input,select,textarea,a[href],label');const forwarded=label?.tagName==='LABEL'?label.control:null;
  return !!(forwarded&&forwarded!==control&&submitControl(forwarded)&&forwarded.form);};
 const facts=e=>{const {control,label,form}=nativeContext(e);if(control&&secret(control))return {code:'computer_browser_secret_field'};
  const all=Array.from(form?.elements||[control||e]);const fields=all.filter(f=>!secret(f)).map(f=>({name:name(f,true),htmlName:f.getAttribute('name')||'',value:String(f.value||''),type:(f.getAttribute('type')||'').toLowerCase(),disabled:!!f.disabled,checked:['checkbox','radio'].includes((f.getAttribute('type')||'').toLowerCase())?!!f.checked:undefined,selected:f.tagName==='SELECT'?Array.from(f.options).filter(o=>o.selected).map(o=>o.value):undefined}));
  if(fields.length>100||fields.some(f=>f.value.length>12000))return {code:'computer_browser_snapshot_limit'};
  const activation=control?{...controlFacts(control),label:label?{ref:ref(label),for:label.getAttribute('for')}:undefined}:undefined;
  const data={url:location.href,...controlFacts(e),activation,formRef:form?ref(form):undefined,formId:form?.getAttribute('id'),formAction:form?.getAttribute('action'),formMethod:form?.getAttribute('method'),formTarget:form?.getAttribute('target'),formEnctype:form?.getAttribute('enctype'),formNoValidate:form?.hasAttribute('novalidate'),formNames:all.flatMap(f=>[f.getAttribute('name')||'',name(f,true)]),fields};
  return {...data,revision:JSON.stringify(data)};};
`;
export const computerBrowserObservation = `(() => {${browserDomHelpers}
 const text=[];const walker=document.createTreeWalker(document.body||document.documentElement,NodeFilter.SHOW_TEXT);let node,length=0;
 while((node=walker.nextNode())&&length<12000){const p=node.parentElement;if(!p||p.closest(excluded)||editable(p))continue;const s=getComputedStyle(p);if(s.display==='none'||s.visibility==='hidden')continue;const t=(node.textContent||'').trim().slice(0,12000-length);if(t){text.push(t);length+=t.length;}}
 // Report the visible heading and declared direction as data, including for read-only tasks.
 const visibleHeader=e=>!editable(e)&&getComputedStyle(e).visibility!=='hidden'&&e.getClientRects().length>0;
 const sorting=Array.from(document.querySelectorAll('th[aria-sort],[role="columnheader"][aria-sort]'))
  .filter(e=>sortDirection(e)&&visibleHeader(e)).slice(0,6)
  .map(e=>({column:safeText(e).slice(0,80),direction:sortDirection(e)})).filter(v=>v.column);
 const controls='a,button,input,select,textarea,[role="button"],[contenteditable]';
 // Include script-driven headers, but keep the real control when a header wraps a button.
 const elements=Array.from(document.querySelectorAll(controls+',th,[role="columnheader"]')).filter(e=>{
  if(!heading(e)||e.matches(controls))return true;
  const style=getComputedStyle(e);
  // Delegated listeners need no inline handler, role or pointer cursor.
  return visibleHeader(e)&&!e.querySelector(controls)&&
   (e.closest('thead')||style.cursor==='pointer'||e.hasAttribute('tabindex')||e.hasAttribute('aria-sort')||e.hasAttribute('onclick'));
 }).slice(0,100).map(e=>({ref:ref(e),tag:e.tagName.toLowerCase(),type:(e.getAttribute('type')||'').toLowerCase(),name:name(e).slice(0,128)}));
 const firstHeading=Array.from(document.querySelectorAll('h1,[role="heading"][aria-level="1"]')).find(visibleHeader);
 const pageTitle=document.querySelector('head title');
 const title=pageTitle&&!editable(pageTitle)?(pageTitle.textContent||'').trim().slice(0,256):'';
 const h1=firstHeading?safeText(firstHeading).slice(0,256):'';
 return {url:location.href,title,h1,text:text.join('\\n'),truncated:length>=12000,elements,sorting};
})()`;
export function inspectBrowserTarget(ref: string): string {
  return `(() => {${browserDomHelpers}const e=registry.nodes.get(${JSON.stringify(ref)})?.deref();if(!e||!e.isConnected||e.ownerDocument!==document)return {code:'computer_browser_stale'};if(secret(e))return {code:'computer_browser_secret_field'};return facts(e);})()`;
}
/** Revision and secret-field recheck are in the same synchronous task as input: no awaited DOM TOCTOU gap. */
export function dispatchBrowserTarget(ref: string, revision: string, op: BrowserInput): string {
  const payload = JSON.stringify({ kind: op.kind, value: "value" in op ? op.value : undefined });
  return `(() => {${browserDomHelpers}
 const e=registry.nodes.get(${JSON.stringify(ref)})?.deref();if(!e||!e.isConnected||e.ownerDocument!==document)return {code:'computer_browser_stale'};
 if(secret(e))return {code:'computer_browser_secret_field'};
 const live=facts(e);if(live.code)return live;if(live.revision!==${JSON.stringify(revision)})return {code:'computer_browser_stale'};
 const op=${payload};if(e.disabled)return {code:'computer_browser_target_invalid'};
 if(op.kind==='click'){if(unreviewedLabelClick(e))return {code:'computer_browser_target_invalid'};e.click();}
 else if(op.kind==='submit'){const {control,form}=nativeContext(e);const submitter=control||e;
  if(!form||submitter.form!==form||!submitControl(submitter)||submitter.disabled)return {code:'computer_browser_target_invalid'};form.requestSubmit(submitter);}
 else if(op.kind==='select'){if(e.tagName!=='SELECT'||!Array.from(e.options).some(o=>o.value===op.value&&!o.disabled))return {code:'computer_browser_target_invalid'};setValue(e,op.value);e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));}
 else {if(!['INPUT','TEXTAREA'].includes(e.tagName)||e.readOnly)return {code:'computer_browser_target_invalid'};const enter=/[\\r\\n]/.test(op.value);const form=nativeContext(e).form;
  if(enter&&e.form!==form)return {code:'computer_browser_target_invalid'};e.focus();setValue(e,op.value.replace(/[\\r\\n]/g,''));e.dispatchEvent(new Event('input',{bubbles:true}));if(enter){e.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));if(form)form.requestSubmit();}}
 return {state:'sent'};
})()`;
}
export function actionFacts(value: unknown): BrowserActionFacts {
  if (!value || typeof value !== "object") throw new AppError("computer_browser_unavailable", 409);
  const v = value as Record<string, unknown>;
  if (typeof v.code === "string") throw new AppError(v.code, 409);
  if (typeof v.url !== "string" || typeof v.ref !== "string" || typeof v.revision !== "string" || !Array.isArray(v.fields) || !Array.isArray(v.formNames) || Buffer.byteLength(JSON.stringify(v)) > 32768) throw new AppError("computer_browser_snapshot_limit", 409);
  return v as unknown as BrowserActionFacts;
}
