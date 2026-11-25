// Adapted from Watermelon UI Copy Confirm (MIT).
import {AnimatePresence} from "motion/react";
import * as m from "motion/react-m";
import {useReducedMotion} from "../reduced-motion.ts";
import {Check, Copy} from "lucide-react";
import {useEffect, useRef, useState} from "react";

export function CopyConfirm({value}: {value: string}) {
  const [copied,setCopied] = useState(false);
  const [failed,setFailed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const reduceMotion = useReducedMotion();

  useEffect(()=>()=>clearTimeout(timer.current),[]);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(value);
      setFailed(false);
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(()=>setCopied(false),1800);
    } catch {
      setFailed(true);
    }
  }

  return <>
    <button type="button" className="button secondary copy-action" data-copied={copied} onClick={handleCopy}>
      <span className="copy-icon" aria-hidden="true">
        <AnimatePresence initial={false}>
          <m.span key={copied?"check":"copy"} initial={reduceMotion?false:{opacity:0,scale:.72,y:2}}
            animate={{opacity:1,scale:1,y:0}} exit={{opacity:0,scale:.78,y:-2}}
            transition={{duration:reduceMotion?0:.16}}>
            {copied?<Check size={15}/>:<Copy size={15}/>}
          </m.span>
        </AnimatePresence>
      </span>
      <span aria-live="polite">{copied?"Copied":"Copy token"}</span>
    </button>
    {failed && <div className="error" role="alert">Clipboard access was denied. Select and copy the token manually.</div>}
  </>;
}
