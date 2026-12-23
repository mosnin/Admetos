// workerd treats every named export as an entry point. Keep the constants
// shared by unit tests out of the deployed module's handler table.
export { default, SessionVault } from "./index";
