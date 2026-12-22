import { installationSteps } from "./setup-installation.js";
import { activationSteps } from "./setup-activation.js";
import { SETUP_STEP_IDS } from "./setup-paths.js";

const ALL_SETUP_STEPS = [...installationSteps, ...activationSteps];

const SETUP_STEPS = ALL_SETUP_STEPS.filter((step) => SETUP_STEP_IDS.includes(step.id));

export { SETUP_STEPS };
