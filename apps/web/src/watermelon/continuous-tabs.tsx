// Adapted from Watermelon UI Continuous Tabs (MIT).
import {useId, type KeyboardEvent} from "react";
import {LayoutGroup} from "motion/react";
import * as m from "motion/react-m";
import {useReducedMotion} from "../reduced-motion.ts";

type Tab = {id: string; label: string};

type ContinuousTabsProps = {
  tabs: readonly Tab[];
  activeId: string;
  label: string;
  onChange: (id: string) => void;
};

export function ContinuousTabs({tabs,activeId,label,onChange}: ContinuousTabsProps) {
  const group = useId();
  const reduceMotion = useReducedMotion();

  function move(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number;
    switch (event.key) {
      case "ArrowLeft": next = (index-1+tabs.length)%tabs.length; break;
      case "ArrowRight": next = (index+1)%tabs.length; break;
      case "Home": next = 0; break;
      case "End": next = tabs.length-1; break;
      default: return;
    }
    event.preventDefault();
    event.currentTarget.parentElement?.querySelectorAll("button")[next]?.focus();
    onChange(tabs[next].id);
  }

  return <LayoutGroup id={group}>
    <div className="segments" role="group" aria-label={label}>
      {tabs.map((tab,index) => {
        const isActive = activeId === tab.id;
        return <button key={tab.id} type="button" aria-pressed={isActive} onClick={()=>onChange(tab.id)} onKeyDown={event=>move(event,index)}>
          {isActive && !reduceMotion && <m.span layoutId="active-pill" className="segment-pill" aria-hidden="true"
            transition={{type:"spring",stiffness:420,damping:34,mass:.8}}/>}
          <span className="segment-label">{tab.label}</span>
        </button>;
      })}
    </div>
  </LayoutGroup>;
}
