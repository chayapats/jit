import { useLayoutEffect, useRef, type ReactNode, type Ref } from "react";
import type { Copy } from "./copy";
import { Icon } from "./icons";

/** The shell identifies the conversation. This heading identifies the open tool. */
export function FeatureHeading({ id, title, lead, children, heading }: {
  id: string; title: string; lead?: ReactNode; children?: ReactNode; heading?: Ref<HTMLHeadingElement>;
}) {
  return <header className="feature-heading">
    <div><h1 id={id} tabIndex={-1} ref={heading}>{title}</h1>{lead && <p>{lead}</p>}</div>
    {children}
  </header>;
}

/** Keep one live panel across resizes. Native modality makes the underlying phone UI inert. */
export function useResponsiveDialog() {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const panel = dialog.current!;
    const narrow = matchMedia("(max-width: 900px)");
    const present = () => {
      const focus = document.activeElement;
      panel.close();
      if (narrow.matches) panel.showModal(); else panel.show();
      if (focus instanceof HTMLElement && panel.contains(focus)) focus.focus({ preventScroll: true });
      else panel.querySelector("h2")?.focus({ preventScroll: true });
    };
    present();
    narrow.addEventListener("change", present);
    return () => { narrow.removeEventListener("change", present); panel.close(); };
  }, []);
  return dialog;
}

/** An inspector closes locally. Closing it never changes the selected resource. */
export function Inspector({ title, id, label, className = "", children, onClose, t }: {
  id: string; title: string; label?: string; className?: string; children: ReactNode; onClose(): void; t: Copy;
}) {
  const dialog = useResponsiveDialog();
  return <dialog ref={dialog} className={`inspector ${className}`} aria-label={label} aria-labelledby={label ? undefined : id}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onKeyDown={event => { if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); onClose(); } }}>
    <header>
      <h2 id={id} tabIndex={-1}>{title}</h2>
      <button type="button" className="icon-button" aria-label={t("s16.common.close")} onClick={onClose}><Icon name="close" /></button>
    </header>
    {children}
  </dialog>;
}
