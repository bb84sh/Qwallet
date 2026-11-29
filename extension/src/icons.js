// Interface icons from Lucide (https://lucide.dev), ISC License, bundled from lucide-static. Credited in
// About and credits and in licenses/THIRD-PARTY.txt. Sized and coloured by CSS (currentColor).
import {
  Activity, ArrowDownLeft, ArrowLeftRight, ArrowUpRight, Atom, BadgeCheck, Check, ChevronLeft, Coins, Copy, Download, ExternalLink,
  Eye, EyeOff, Flame, Info, KeyRound, LayoutGrid, Lock, LockOpen, Plus, RefreshCw, Route, Settings, ShieldCheck, Sparkles, Sprout,
  SquareTerminal, Upload, Wallet, X,
} from "lucide-static";

const icon = (svg) => svg.replace("<svg", '<svg aria-hidden="true" focusable="false"');

export const ICONS = {
  send: icon(ArrowUpRight),
  receive: icon(ArrowDownLeft),
  swap: icon(ArrowLeftRight),
  grid: icon(LayoutGrid),
  add: icon(Plus),
  wallet: icon(Wallet),
  activity: icon(Activity),
  settings: icon(Settings),
  lock: icon(Lock),
  unlock: icon(LockOpen),
  copy: icon(Copy),
  back: icon(ChevronLeft),
  external: icon(ExternalLink),
  check: icon(Check),
  close: icon(X),
  refresh: icon(RefreshCw),
  stake: icon(Sprout),
  coin: icon(Coins),
  download: icon(Download),
  upload: icon(Upload),
  atom: icon(Atom),
  terminal: icon(SquareTerminal),
  key: icon(KeyRound),
  eye: icon(Eye),
  eyeOff: icon(EyeOff),
  shield: icon(ShieldCheck),
  badge: icon(BadgeCheck),
  route: icon(Route),
  flame: icon(Flame),
  info: icon(Info),
  sparkles: icon(Sparkles),
};
