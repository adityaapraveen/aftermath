import "@fontsource-variable/dm-sans/index.css";
import "@fontsource/barlow-condensed/latin-600.css";
import "./style.css";

import {QueryClient, QueryClientProvider} from "@tanstack/react-query";
import {StrictMode, useEffect, useState} from "react";
import {createRoot} from "react-dom/client";
import {BrowserRouter, Route, Routes, useLocation} from "react-router";
import {Landing} from "./components.tsx";
import {Assets, Dashboard, FindingView, NotFound, Overview, ScanView, Scans, Settings, Timeline} from "./dashboard.tsx";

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
    <Route path="/app" element={<Dashboard theme={theme} toggleTheme={toggleTheme}/>}>
      <Route index element={<Overview/>}/>
      <Route path="timeline" element={<Timeline/>}/>
      <Route path="assets" element={<Assets/>}/>
      <Route path="scans" element={<Scans/>}/>
      <Route path="scans/:scanId" element={<ScanView/>}/>
      <Route path="findings/:findingId" element={<FindingView/>}/>
      <Route path="settings" element={<Settings/>}/>
    </Route>
    <Route path="*" element={<NotFound/>}/>
  </Routes>;
}

createRoot(document.getElementById("root")!).render(<StrictMode><QueryClientProvider client={cache}><BrowserRouter><App/></BrowserRouter></QueryClientProvider></StrictMode>);
