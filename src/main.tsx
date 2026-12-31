import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import "./index.css";
import { iniciarRealtime } from "@/store/realtimeStore";

iniciarRealtime();

createRoot(document.getElementById("root")!).render(<App />);
