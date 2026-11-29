// Desinstala el servidor de sincronización: quita el arranque automático y lo detiene (no toca el
// Funnel del PC). Los datos se conservan. Se ejecuta desde desinstalar-servidor.bat.
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import * as U from './comun.mjs';

const leer = f => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };

U.linea(); console.log('Gestor de Emergencias UCO · Desinstalación del servidor de sincronización'); U.linea();
const puerto = U.puertoInstalado(leer(U.RUTAS.arrancar));
U.run(U.SCHTASKS, ['/End', '/TN', U.TAREA]);
const d = U.run(U.SCHTASKS, ['/Delete', '/TN', U.TAREA, '/F']);
console.log((d.code === 0 ? '[OK] Arranque automático eliminado' : '[--] No había tarea programada'));
if (U.SIM) { try { process.kill(Number(leer(join(U.BASE, 'pid-prueba.txt')))); } catch { } }
else { const pid = U.pidEnPuerto(puerto); if (pid) U.run('taskkill', ['/F', '/T', '/PID', pid]); }
console.log('[OK] Servidor detenido');
// El Funnel del PC no se toca: lo usan otros programas (KSP). UCO se publica con su acceso propio
// (tarea «GestorUCO Acceso Tailscale»), que se quita aparte si hiciera falta.
console.log('[--] El Funnel del PC no se modifica (lo usan otros programas)');
for (const x of [join(U.BASE, 'servidor'), U.RUTAS.app, U.RUTAS.arrancar, U.RUTAS.tarea, join(U.BASE, 'pid-prueba.txt')]) rmSync(x, { recursive: true, force: true });
console.log('\nLos datos se conservan en ' + U.RUTAS.datos + '. Bórralos a mano solo si ya no los necesitas.');
U.linea();
