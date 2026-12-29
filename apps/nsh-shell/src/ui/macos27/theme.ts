// Apple macOS 27 UI Kit 运行时主题桥接。

import { colorScheme } from "nsh";
import { macos27Tokens, type Macos27ColorSet } from "./tokens.ts";

export function isMacos27Dark(): boolean {
  return colorScheme() === "dark";
}

export function macos27(): Macos27ColorSet {
  return macos27Tokens(isMacos27Dark());
}
