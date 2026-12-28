import { createContext, useContext } from "react";

export const OnboardingActionContext = createContext(false);
export const useOnboardingAction = () => useContext(OnboardingActionContext);
