import type { IconName } from "./icons";

/** Decorative variations of Jit's seated silhouette. All labels live on the surrounding controls. */
export function WelcomeArt() {
  return <svg className="welcome-art" viewBox="0 0 284 146" fill="none" aria-hidden="true">
    <g stroke="#201f37" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
      <ellipse cx="143" cy="134" rx="49" ry="5" fill="currentColor" stroke="none" opacity=".12" />
      <g transform="rotate(-12 142 78)">
        <ellipse cx="142" cy="78" rx="115" ry="26" stroke="currentColor" strokeDasharray="3 7" strokeWidth="1.5" opacity=".5" />
        <circle cx="246" cy="67" r="12" fill="#ffa68a"/>
        <path d="M234 66c-17 6-9 12 14 6 14-4 22-12 8-10" />
        <circle cx="242" cy="63" r="2" fill="white" stroke="none"/>
      </g>
      <path d="M61 23q0 14 13 16-13 2-13 16-2-14-14-16 12-2 14-16Z" fill="#ffcc32"/>
      <path d="M214 91q1 11 11 13-10 1-11 12-2-11-11-12 9-2 11-13Z" fill="#ffcb32"/>
      <circle cx="83" cy="107" r="5.5" fill="#67dfc0"/>
      <path d="m194 22 6-9m2 16 10-3M24 65l7 7m0-7-7 7m232 14 6 5m0-6-6 7" stroke="currentColor" strokeWidth="2.7"/>
      <path d="M102 111c-10 2-13 14-3 16h86c10-2 7-14-3-16l-12-17-9-11h-38l-9 11Z" fill="#7060f9" strokeWidth="3"/>
      <path d="M96 119c19 7 31-2 46-2 15 0 26 9 46 2 2 4-1 7-5 7h-82q-7-2-5-7" fill="#4937cd" stroke="none"/>
      <path d="M117 101q2 13 19 12 9-1 5 10m26-22q-2 13-19 12-9-1-5 10" />
      <path d="M126 87q16 15 32 0" strokeWidth="6" stroke="#ffcf45"/>
      <g transform="rotate(-6 142 56)">
        <path d="M141 35V21" strokeWidth="3.5"/>
        <circle cx="141" cy="15" r="7.5" fill="#ffd043"/>
        <path d="M102 59V48c1-31 77-31 79 0v11" fill="#9b89ff" strokeWidth="3"/>
        <rect x="96" y="50" width="92" height="28" rx="10" fill="#8271ff" strokeWidth="3"/>
        <rect x="104" y="31" width="76" height="57" rx="20" fill="white" strokeWidth="3"/>
        <path d="M106 64q4 19 26 18h21q22 0 25-18-1 22-19 22h-33q-19 0-20-22" fill="#dbd9ff" stroke="none"/>
        <rect x="112" y="40" width="60" height="39" rx="15" fill="#222138" stroke="none"/>
        <path d="M122 57q6 10 13 0m14 0q6 10 13 0" stroke="#fafaff" strokeWidth="3.5"/>
        <path d="M119 65h5m36 0h5" stroke="#ff9b98" strokeWidth="3"/>
      </g>
    </g>
  </svg>;
}

/** Small hand-drawn cues for common tasks and empty collections. */
export function TaskArt({ name }: { name: IconName }) {
  return <svg className="task-art" viewBox="0 0 48 48" fill="none" stroke="#25233b" strokeWidth="2.1"
    strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
    {name === "globe" || name === "search" ? <g transform="rotate(-18 24 24)">
      <circle cx="24" cy="24" r="17.5" fill="#80c5ff"/>
      <ellipse cx="24" cy="24" rx="8" ry="17.5"/><path d="M7 24h34M10 14q14 8 28 0m0 20q-14-8-28 0"/>
      <path d="M39 5q1 7 7 8-6 1-7 8-1-7-7-8 6-1 7-8Z" fill="#ffdb56"/>
    </g> : name === "calendar" || name === "repeat" ? <g transform="rotate(8 24 24)">
      <rect x="6" y="9" width="36" height="32" rx="6" fill="#ff8d78"/>
      <path d="M6 19h36v16q0 6-6 6H12q-6 0-6-6Z" fill="#fff8ed"/>
      <path d="M15 5v8m18-8v8" strokeWidth="3"/><path d="m17 29 5 5 9-10" stroke="#167750" strokeWidth="3.5"/>
    </g> : name === "file" ? <g transform="rotate(-10 24 24)">
      <rect x="9" y="8" width="30" height="34" rx="4" fill="#4bcbae"/>
      <rect x="14" y="5" width="24" height="31" rx="3" fill="#fff"/>
      <path d="M19 13h14m-14 6h10"/><path d="M5 23h14l4 5h20l-4 11q-1 3-4 3H12q-3 0-4-3Z" fill="#70e4b8"/>
    </g> : <g transform="rotate(-8 24 24)">
      <path d="M8 31 33 6q3-3 6 0l4 4q2 3-1 6L17 41 5 43Z" fill="#ffd55d"/>
      <path d="m8 31 9 10-12 2Z" fill="#fff5eb"/>
      <path d="m29 10 10 9 4-4q2-3-1-6l-4-4q-3-2-6 1Z" fill="#fd9095"/>
      <path d="m13 36 20-20M7 38l4 3m-1-34v12M4 13h12"/>
    </g>}
  </svg>;
}
