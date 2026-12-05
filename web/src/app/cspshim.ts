// Put first among the page's imports: the <style> shim is in place before the terminal (made as
// its module loads) or the editor adds a <style> of their own, so the page's Content-Security-Policy
// never has one to refuse and the console stays clean (views/repos/cspstyles.ts).
import { installStyleShim } from '../views/repos/cspstyles.ts';

installStyleShim();
