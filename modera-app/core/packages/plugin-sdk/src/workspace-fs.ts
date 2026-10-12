import * as local from "node:fs/promises";
import { isRemotePath } from "./workspace-path";
import { remoteTransport } from "./workspace-transport";

function routed<K extends keyof typeof local>(name: K): (typeof local)[K] {
  return ((...args: unknown[]) => {
    if (!args.some(isRemotePath)) return (local[name] as Function)(...args);
    return remoteTransport().file(name, args);
  }) as (typeof local)[K];
}
export const access = routed("access");
export const chmod = routed("chmod");
export const copyFile = routed("copyFile");
export const lstat = routed("lstat");
export const stat = routed("stat");
export const mkdir = routed("mkdir");
export const mkdtemp = routed("mkdtemp");
export const open = routed("open");
export const opendir = routed("opendir");
export const readdir = routed("readdir");
export const readFile = routed("readFile");
export const readlink = routed("readlink");
export const realpath = routed("realpath");
export const rename = routed("rename");
export const rm = routed("rm");
export const rmdir = routed("rmdir");
export const unlink = routed("unlink");
export const link = routed("link");
export const writeFile = routed("writeFile");
export const appendFile = routed("appendFile");
