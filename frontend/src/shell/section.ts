/** Which section is open, for the step bar that each page draws. */

import { createContext, useContext } from "react";
import type { Section } from "../lib/router";

export const SectionContext = createContext<Section>("overview");
export const useSection = () => useContext(SectionContext);
