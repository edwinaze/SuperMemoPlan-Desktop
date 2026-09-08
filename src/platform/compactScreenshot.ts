import { toBlob } from "html-to-image";
import { copyPng } from "./files";

const COMPACT_WIDTH = 790;

function syncInputValues(source: Element, clone: Element) {
  const sourceInputs = source.querySelectorAll<HTMLInputElement>("input");
  const cloneInputs = clone.querySelectorAll<HTMLInputElement>("input");
  sourceInputs.forEach((input, index) => {
    const target = cloneInputs[index];
    if (!target) return;
    target.value = input.value;
    target.setAttribute("value", input.value);
  });
}

export async function copyCompactScreenshot(): Promise<boolean> {
  const commandStrip = document.querySelector<HTMLElement>(".command-strip");
  const planGrid = document.querySelector<HTMLElement>(".plan-grid");
  if (!commandStrip || !planGrid) {
    throw new Error("Could not find the schedule export region");
  }

  const stage = document.createElement("div");
  const commandClone = commandStrip.cloneNode(true) as HTMLElement;
  const gridClone = planGrid.cloneNode(true) as HTMLElement;
  syncInputValues(commandStrip, commandClone);
  syncInputValues(planGrid, gridClone);

  commandClone.querySelectorAll(".plan-menu, .plan-dropdown").forEach((element) => element.remove());
  gridClone.querySelectorAll(".grid-row.is-current").forEach((row) => row.classList.remove("is-current"));

  stage.className = "compact-export-stage";
  stage.style.position = "fixed";
  stage.style.left = "0";
  stage.style.top = "0";
  stage.style.zIndex = "-2147483648";
  stage.style.pointerEvents = "none";
  stage.style.width = `${COMPACT_WIDTH}px`;
  stage.style.background = "#0a1013";
  stage.style.overflow = "hidden";
  commandClone.style.width = `${COMPACT_WIDTH}px`;
  gridClone.style.width = `${COMPACT_WIDTH}px`;
  stage.append(commandClone, gridClone);
  document.body.append(stage);

  try {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const blob = await toBlob(stage, {
      backgroundColor: "#0a1013",
      cacheBust: true,
      pixelRatio: 1,
      width: COMPACT_WIDTH,
      height: stage.scrollHeight,
      style: {
        position: "relative",
        left: "0",
        top: "0",
        zIndex: "0",
      },
    });
    if (!blob) throw new Error("Could not render the compact screenshot");
    return copyPng(blob);
  } finally {
    stage.remove();
  }
}
