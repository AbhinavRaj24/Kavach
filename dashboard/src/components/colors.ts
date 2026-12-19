import type { Kind } from "../types";

/** Vehicle kinds. Kept clear of the status colours (amber fog, red danger, green OK). */
export const KIND_COLOR: Record<Kind, string> = {
  car: "#8ec5ff",
  truck: "#c3a6ff",
  bus: "#5ed3c7",
  bike: "#e6edf2",
};

export const KIND_LABEL: Record<Kind, string> = {
  car: "Car",
  truck: "Truck",
  bus: "Bus",
  bike: "Two-wheeler",
};
