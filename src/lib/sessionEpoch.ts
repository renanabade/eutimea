// Invalidates delayed responses from an earlier login/logout in this document.
let epoch = 0;
export const sessionEpoch = () => epoch;
export const advanceSessionEpoch = () => ++epoch;
