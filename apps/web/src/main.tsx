import "@fontsource-variable/dm-sans/index.css";
import "@fontsource/barlow-condensed/latin-600.css";
import "./style.css";

import {QueryClient, QueryClientProvider} from "@tanstack/react-query";
import {lazy, StrictMode, Suspense, useEffect, useState} from "react";
import {createRoot} from "react-dom/client";
import {BrowserRouter, Navigate, Route, Routes, useLocation} from "react-router";
import {LazyMotion, MotionConfig} from "motion/react";
import {Landing, Loading} from "./components.tsx";
import {useReducedMotion} from "./reduced-motion.ts";
const Dashboard = lazy(()=>import("./dashboard.tsx"));
const Demo=lazy(()=>import("./demo.tsx"));
const loadMotion = ()=>import("./motion-features.ts").then(module=>module.default);

const cache = new QueryClient({defaultOptions:{queries:{retry:false,staleTime:5000,refetchOnWindowFocus:false}}});

function App() {
  const [theme,setTheme] = useState(()=>localStorage.getItem("aftermath-theme")==="light"?"light":"dark");
  const location = useLocation();
  useEffect(()=>{
    document.documentElement.dataset.theme=theme;
    localStorage.setItem("aftermath-theme",theme);
  },[theme]);
  useEffect(()=>{
    if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
    else window.scrollTo(0,0);
  },[location.pathname,location.hash]);
  const toggleTheme = ()=>setTheme(value=>value==="dark"?"light":"dark");
  return <Routes>
    <Route path="/" element={<Landing theme={theme} toggleTheme={toggleTheme}/>}/>
    <Route path="/demo" element={<Suspense fallback={<Loading/>}><Demo/></Suspense>}/>
    <Route path="/app/*" element={<Suspense fallback={<main className="sign-in"><Loading/></main>}>
      <Dashboard theme={theme} toggleTheme={toggleTheme}/>
    </Suspense>}/>
    <Route path="*" element={<Navigate to="/app" replace/>}/>
  </Routes>;
}

function Root() {
  const reduceMotion = useReducedMotion();
  return <QueryClientProvider client={cache}>
    <BrowserRouter><MotionConfig reducedMotion={reduceMotion?"always":"never"}>
      <LazyMotion features={loadMotion} strict><App/></LazyMotion>
    </MotionConfig></BrowserRouter>
  </QueryClientProvider>;
}

createRoot(document.getElementById("root")!).render(<StrictMode><Root/></StrictMode>);
