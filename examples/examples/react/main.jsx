import React, { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { useVeytraxa } from "veytraxa/react";

function Viewer({ label }) {
  const { canvas, state } = useVeytraxa({ manifest: "/veytraxa/cloud/data.json", initialChunks: 1 });
  return <section data-status={state.status}><h2>{label}</h2><canvas ref={canvas} hidden={state.status !== "ready"} />
    {state.status === "error" && <p role="status">{String(state.error)}</p>}
    <button disabled={state.status !== "ready"} onClick={() => {
      if (state.status !== "ready") return;
      state.scene.updatePoint(0, [0.15, 0, 0, 10, 0]);
      state.scene.render();
      document.querySelector("#action").textContent = "Updated " + label;
    }}>Move point</button>
  </section>;
}
function App() {
  const [shown, show] = useState(true);
  return <><h1>Independent React viewers</h1><button id="toggle" onClick={() => show(!shown)}>Toggle second</button>
    <p id="action" role="status"></p><Viewer label="First" />{shown && <Viewer label="Second" />}</>;
}
createRoot(document.querySelector("#root")).render(<StrictMode><App /></StrictMode>);
