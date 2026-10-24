/**
 * Browser automation primitives shared by the plugins that drive a browser.
 *
 * This is a library, not a service: a plugin that needs a browser bundles these
 * modules and launches its own driver. Moving the capability behind a service
 * contribution point is a later step; until then this subpath is the one place
 * the launching, egress validation and executable discovery logic lives.
 */
export * from "./discovery";
export * from "./driver";
export * from "./egress";
export * from "./system-proxy";
export { abortable } from "../abort";
