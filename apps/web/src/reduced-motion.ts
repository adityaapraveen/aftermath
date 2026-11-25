import {useSyncExternalStore} from "react";

const preference = "(prefers-reduced-motion: reduce)";

function subscribe(onChange: () => void) {
  const media = window.matchMedia(preference);
  media.addEventListener("change",onChange);
  return ()=>media.removeEventListener("change",onChange);
}

function snapshot() {
  return window.matchMedia(preference).matches;
}

export function useReducedMotion() {
  return useSyncExternalStore(subscribe,snapshot);
}
