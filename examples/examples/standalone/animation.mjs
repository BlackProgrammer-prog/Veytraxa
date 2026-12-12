import { createAnimationPlayer } from "veytraxa/animation";
const canvas = document.querySelector("#animation");
const ctx = canvas.getContext("2d");
const plan = await fetch("/veytraxa/animation/animation.json").then((response) => {
  if (!response.ok) throw new Error("Animation unavailable");
  return response.json();
});
const player = createAnimationPlayer(plan);
function draw(tick) {
  player.sample(tick);
  player.draw(ctx);
  canvas.dataset.tick = player.tick;
}
draw(0);
document.querySelector("#animate").onclick = () => {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return draw(60);
  const started = performance.now();
  function frame(now) {
    const tick = Math.min(60, Math.floor((now - started) * 0.06));
    draw(tick);
    if (tick < 60 && canvas.isConnected) requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
};
