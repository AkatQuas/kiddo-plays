/**
 * The address other devices on the LAN use to open this server.
 */

import { execFile } from "node:child_process";
import os from "node:os";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const PRIVATE_PREFIXES = ["192.168.", "10.", "172."];

export async function discoverLanIp({ run = null, system = null } = {}) {
  const platform = system ?? os.platform();
  const runner = run ?? defaultRun;
  for (const command of commands(platform)) {
    try {
      const result = await runner(command);
      const output = result?.stdout || "";
      if (result?.returncode != null && result.returncode !== 0) {
        continue;
      }
      const found = parseLanIp(output);
      if (found) {
        return found;
      }
    } catch {
      continue;
    }
  }
  return "127.0.0.1";
}

export function parseLanIp(output) {
  const candidates = [];
  for (const token of String(output).replace(/[,;]/g, " ").split(/\s+/)) {
    let ip = token.split("/")[0].trim();
    if (ip.endsWith(":")) {
      continue;
    }
    if (ip.includes(":") && ip.split(":").length === 2 && ip.split(":")[1].includes(".")) {
      ip = ip.split(":")[1];
    }
    if (isUsable(ip)) {
      candidates.push(ip);
    }
  }
  if (!candidates.length) {
    return null;
  }
  for (const prefix of PRIVATE_PREFIXES) {
    for (const ip of candidates) {
      if (ip.startsWith(prefix) && isPrivate172(ip)) {
        return ip;
      }
    }
  }
  return candidates[0];
}

function commands(system) {
  if (system === "win32" || system === "Windows") {
    return [["ipconfig"]];
  }
  if (system === "darwin" || system === "Darwin") {
    return [["ifconfig"]];
  }
  return [
    ["hostname", "-I"],
    ["ip", "addr"],
  ];
}

async function defaultRun(command) {
  const [bin, ...args] = command;
  const { stdout } = await execFileAsync(bin, args, {
    timeout: 2000,
    windowsHide: true,
    encoding: "utf8",
  });
  return { stdout, returncode: 0 };
}

function isUsable(ip) {
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip)) {
    return false;
  }
  const parts = ip.split(".").map(Number);
  if (parts.some((part) => part > 255)) {
    return false;
  }
  if (ip === "127.0.0.1" || ip.startsWith("127.")) {
    return false;
  }
  if (ip.startsWith("169.254.")) {
    return false;
  }
  return isPrivateV4(ip);
}

function isPrivateV4(ip) {
  if (ip.startsWith("10.")) {
    return true;
  }
  if (ip.startsWith("192.168.")) {
    return true;
  }
  if (ip.startsWith("172.")) {
    return isPrivate172(ip);
  }
  return false;
}

function isPrivate172(ip) {
  if (!ip.startsWith("172.")) {
    return true;
  }
  const second = Number(ip.split(".")[1]);
  return second >= 16 && second <= 31;
}
