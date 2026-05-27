/**
 * Detector registry. Adding a new platform: drop a `.ts` file next to this
 * one that default-exports a `Detector`, then add it here. The runner
 * iterates the array in order — but order doesn't affect results, only
 * the slot a detector occupies in the per-muni `matches` list.
 */
import type { Detector } from "./types";
import openEplatform from "./open-eplatform";
import sitevision from "./sitevision";
import episerver from "./episerver";
import netpublicator from "./netpublicator";
import meetingsPlus from "./meetings-plus";
import infracontrol from "./infracontrol";
import jobPlatforms from "./job-platforms";
import library from "./library";
import booking from "./booking";

export const detectors: Detector[] = [
  openEplatform,
  sitevision,
  episerver,
  netpublicator,
  meetingsPlus,
  infracontrol,
  jobPlatforms,
  library,
  booking,
];

export const detectorIds = new Set(detectors.map((d) => d.id));
