"use strict";
// Préchargé dans les processus Node qui exécutent le code du projet : seul ce poste est joignable.
// Un garde-fou, pas un bac à sable : un exécutable natif lancé par le projet n'est pas concerné.
const net = require("node:net");
const dgram = require("node:dgram");

const local = (host) => {
  const name = String(host).replace(/^\[|\]$/g, "").toLowerCase();
  return name === "localhost" || name === "::1" || name === "::" || name === "0.0.0.0" ||
    (net.isIPv4(name) && name.startsWith("127.")) || (name.startsWith("::ffff:127.") && net.isIPv6(name));
};
const refused = (host) => Object.assign(new Error(`Réseau non autorisé par Orcheflow : ${host}`), { code: "ERR_ACCESS_DENIED" });

const { connect } = net.Socket.prototype;
net.Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0];
  const isObject = options !== null && typeof options === "object";
  const host = isObject ? options.path ? undefined : options.host : typeof args[1] === "string" ? args[1] : undefined;
  if (host && !local(host)) {
    process.nextTick(() => this.destroy(refused(host)));
    return this;
  }
  return connect.apply(this, args);
};

for (const method of ["send", "connect"]) {
  const original = dgram.Socket.prototype[method];
  dgram.Socket.prototype[method] = function (...args) {
    const host = args.slice(1).find((value) => typeof value === "string");
    if (host && !local(host)) throw refused(host);
    return original.apply(this, args);
  };
}
