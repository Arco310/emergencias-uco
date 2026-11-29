// Instala el servidor de sincronización del Gestor de Emergencias UCO en este equipo Windows:
// copia los archivos, crea una tarea que lo arranca al encender el equipo y lo publica en
// Internet con una dirección HTTPS fija mediante Tailscale Funnel.
// Se ejecuta desde instalar-servidor.bat (con permisos de administrador).
import { cpSync, mkdirSync, writeFileSync, rmSync, existsSync, readFileSync, copyFileSync, readdirSync, openSync, closeSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import * as U from './comun.mjs';

const AQUI = dirname(fileURLToPath(import.meta.url));
const preguntar = async txt => {
  if (process.env.UCO_SIN_PREGUNTAS) return '';
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { return (await rl.question(txt)).trim(); } finally { rl.close(); }
};
// Respuestas dadas de antemano (opcional): opciones.json junto al instalador, p. ej. { "evitarSuspension": true }
const OPC_FILE = process.env.UCO_OPCIONES || join(AQUI, 'opciones.json');
const OPC = (() => { try { return JSON.parse(readFileSync(OPC_FILE, 'utf8')); } catch { return {}; } })();
/** Quita una opción ya aplicada (p. ej. un código de pruebas) para que no quede guardada en opciones.json */
const quitarOpcion = k => { try { const o = JSON.parse(readFileSync(OPC_FILE, 'utf8')); delete o[k]; writeFileSync(OPC_FILE, JSON.stringify(o, null, 1)); } catch { /* sin opciones.json */ } };
const fallo = msg => { console.log('\n[ERROR] ' + msg); process.exit(1); };
const ok = msg => console.log('[OK] ' + msg);
const libre = p => new Promise(res => { const s = createServer(); s.once('error', () => res(false)); s.listen(p, '127.0.0.1', () => s.close(() => res(true))); });

/** Carpeta solo para el sistema (el servidor) y los administradores, con todo su contenido heredando de
 *  ella. Los permisos se fijan en la carpeta y el contenido se restablece para que los herede: aplicarlos
 *  archivo por archivo (como hacía la 1.2.0) dejaba archivos ilegibles incluso para el servidor. Antes se
 *  toma la propiedad para los administradores, lo que también repara instalaciones con ese problema.
 *  Devuelve los archivos que sigan sin poder leerse. */
function protegerCarpeta(dir) {
  if (!existsSync(dir)) return { ok: true, ilegibles: [] };
  if (U.SIM && !process.env.UCO_ICACLS) return { ok: true, ilegibles: [] };
  U.run(U.TAKEOWN, ['/F', dir, '/R', '/A']);
  const a = U.run(U.ICACLS, [dir, '/inheritance:r', '/grant:r', '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F']);
  if (readdirSync(dir).length) U.run(U.ICACLS, [join(dir, '*'), '/reset', '/T', '/C', '/Q']);
  const ilegibles = [];
  const recorrer = d => {
    for (const f of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, f.name);
      if (f.isDirectory()) recorrer(p); else try { closeSync(openSync(p, 'r')); } catch { ilegibles.push(p); }
    }
  };
  try { recorrer(dir); } catch { ilegibles.push(dir); }
  return { ok: a.code === 0 && !ilegibles.length, ilegibles, out: a.out.trim() };
}
const avisoPermisos = (d, r) => console.log('[AVISO] No se han podido ajustar los permisos de ' + d + (r.ilegibles.length ? ' (archivos ilegibles: ' + r.ilegibles.slice(0, 3).join(', ') + (r.ilegibles.length > 3 ? '…' : '') + ')' : r.out ? ': ' + r.out : ''));

/** Detiene el servidor instalado (tarea programada y proceso) */
async function detener(puerto) {
  U.run(U.SCHTASKS, ['/End', '/TN', U.TAREA]);
  // El lanzador (si lo hay) se detiene antes que el servidor para que no lo vuelva a arrancar
  let lpid = null; try { lpid = readFileSync(join(U.RUTAS.datos, '_servidor', 'lanzador.pid'), 'utf8').trim(); } catch { }
  if (U.SIM) { for (const p of [lpid, (() => { try { return readFileSync(join(U.BASE, 'pid-prueba.txt'), 'utf8'); } catch { return null; } })()]) if (p) try { process.kill(Number(p)); } catch { } }
  else { if (lpid && /^\d+$/.test(lpid)) U.run('taskkill', ['/F', '/T', '/PID', lpid]); const pid = U.pidEnPuerto(puerto); if (pid) U.run('taskkill', ['/F', '/T', '/PID', pid]); }
  await U.esperar(async () => !(await U.salud(U.local(puerto), 1000)), 15);
}
function arrancar(puerto) {
  if (U.SIM) {
    const ch = spawn(U.NODE, U.argsLanzador(puerto), { detached: true, stdio: 'ignore' }); ch.unref();
    writeFileSync(join(U.BASE, 'pid-prueba.txt'), String(ch.pid));
  } else U.run(U.SCHTASKS, ['/Run', '/TN', U.TAREA]);
}
const sello = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
/** Conserva solo las n copias de datos más recientes */
function limpiarCopias(dir, n) {
  const c = readdirSync(dir).filter(x => x.startsWith('datos-')).sort();
  for (const x of c.slice(0, Math.max(0, c.length - n))) rmSync(join(dir, x), { recursive: true, force: true });
}

async function elegirPuerto() {
  // Reinstalación: si ya responde el servidor del Gestor, se detiene para sustituirlo
  if (await U.salud(U.local(U.PUERTO))) {
    console.log('Hay una instalación anterior en marcha: se detiene para actualizarla.');
    await detener(U.PUERTO);
  }
  for (let p = U.PUERTO; p < U.PUERTO + 20; p++) if (await libre(p)) return p;
  fallo('No hay ningún puerto libre entre ' + U.PUERTO + ' y ' + (U.PUERTO + 19) + '.');
}

async function main() {
  U.linea(); console.log('Gestor de Emergencias UCO · Instalación del servidor de sincronización'); U.linea();
  for (const f of [join(AQUI, 'servidor', 'server.mjs'), join(AQUI, 'app', 'index.html')]) if (!existsSync(f)) fallo('Falta ' + f + '. Descomprime el paquete completo antes de instalar.');
  // Instalación anterior: sus carpetas protegidas tienen que poder leerse antes de nada (para detener el
  // servidor, copiar los datos y poder volver atrás)
  for (const d of [join(U.RUTAS.datos, '_servidor'), join(U.BASE, 'copias')]) {
    const r = protegerCarpeta(d);
    if (!r.ok) avisoPermisos(d, r);
  }

  // 1. Archivos en una carpeta fija del equipo
  const puerto = await elegirPuerto();
  // Actualización: se guarda la versión instalada (para volver atrás) y una copia de los datos
  const COPIAS = join(U.BASE, 'copias'); const ANT = join(COPIAS, 'anterior');
  const habia = existsSync(U.RUTAS.servidor);
  if (habia) {
    rmSync(ANT, { recursive: true, force: true }); mkdirSync(ANT, { recursive: true });
    mkdirSync(join(ANT, 'servidor'), { recursive: true });
    for (const f of readdirSync(dirname(U.RUTAS.servidor))) if (f.endsWith('.mjs')) copyFileSync(join(dirname(U.RUTAS.servidor), f), join(ANT, 'servidor', f));
    if (existsSync(U.RUTAS.app)) cpSync(U.RUTAS.app, join(ANT, 'app'), { recursive: true });
    if (existsSync(U.RUTAS.datos)) {
      const d = join(COPIAS, 'datos-' + sello()); cpSync(U.RUTAS.datos, d, { recursive: true });
      limpiarCopias(COPIAS, 5); ok('Copia de seguridad de los datos en ' + d);
    }
    // Las copias contienen los códigos del servidor: solo sistema y administradores
    const rc = protegerCarpeta(COPIAS); if (!rc.ok) avisoPermisos(COPIAS, rc);
  }
  mkdirSync(dirname(U.RUTAS.servidor), { recursive: true });
  // Código del servidor: server.mjs, actualizador y lanzador (actualizaciones automáticas verificadas)
  for (const f of readdirSync(join(AQUI, 'servidor'))) if (f.endsWith('.mjs')) copyFileSync(join(AQUI, 'servidor', f), join(dirname(U.RUTAS.servidor), f));
  rmSync(U.RUTAS.app, { recursive: true, force: true }); cpSync(join(AQUI, 'app'), U.RUTAS.app, { recursive: true });
  mkdirSync(U.RUTAS.datos, { recursive: true });
  const SRV = join(U.RUTAS.datos, '_servidor'); mkdirSync(SRV, { recursive: true });
  // Código SOLO para el entorno de pruebas (CLAUDE_TEST), si se indica en opciones.json: crea y borra
  // espacios de pruebas, nunca el real ni sus datos. Se retira de opciones.json una vez aplicado.
  if (OPC.codigoPruebas) {
    if (!/^[0-9A-Z]{5}(-[0-9A-Z]{5}){3}$/i.test(String(OPC.codigoPruebas))) fallo('codigoPruebas de opciones.json no tiene el formato XXXXX-XXXXX-XXXXX-XXXXX');
    writeFileSync(join(SRV, 'codigo-pruebas.txt'), String(OPC.codigoPruebas).toUpperCase() + '\n');
    quitarOpcion('codigoPruebas'); ok('Código del entorno de pruebas (CLAUDE_TEST) instalado');
  }
  copyFileSync(join(AQUI, 'MOSTRAR-CODIGO-ADMIN.bat'), join(U.BASE, 'MOSTRAR-CODIGO-ADMIN.bat'));
  writeFileSync(U.RUTAS.arrancar, U.arrancarCmd(puerto));
  writeFileSync(U.RUTAS.tarea, U.utf16(U.tareaXml()));
  ok('Archivos en ' + U.BASE + ' (datos en ' + U.RUTAS.datos + ')');

  // 2. Tarea programada: arranca al encender el equipo, sin necesidad de iniciar sesión
  const t = U.run(U.SCHTASKS, ['/Create', '/TN', U.TAREA, '/XML', U.RUTAS.tarea, '/F']);
  if (t.code !== 0) fallo('No se pudo crear la tarea programada: ' + t.out.trim());
  ok('Arranque automático al encender el equipo (tarea «' + U.TAREA + '»)');
  arrancar(puerto);
  const v = await U.esperar(() => U.salud(U.local(puerto)), 40);
  if (!v && habia) {
    // Vuelta atrás automática: se restaura la versión anterior, que sí funcionaba
    console.log('[AVISO] La nueva versión no arranca: se restaura la anterior.');
    await detener(puerto);
    for (const f of readdirSync(join(ANT, 'servidor'))) copyFileSync(join(ANT, 'servidor', f), join(dirname(U.RUTAS.servidor), f));
    if (existsSync(join(ANT, 'app'))) { rmSync(U.RUTAS.app, { recursive: true, force: true }); cpSync(join(ANT, 'app'), U.RUTAS.app, { recursive: true }); }
    arrancar(puerto);
    const va = await U.esperar(() => U.salud(U.local(puerto)), 40);
    fallo(va ? 'La nueva versión no arrancó. Se ha restaurado la anterior (versión ' + va + '), que sigue funcionando. Revisa ' + U.RUTAS.registro : 'El servidor no arranca ni con la versión anterior. Revisa ' + U.RUTAS.registro);
  }
  if (!v) fallo('El servidor no ha arrancado. Revisa ' + U.RUTAS.registro);
  // Los códigos del servidor solo pueden leerlos el sistema (el servidor) y los administradores.
  // Se comprueba también que el propio servidor puede seguir leyéndolos.
  {
    const r = protegerCarpeta(SRV);
    const ver = await fetch(U.local(puerto) + 'api/v1/version', { signal: AbortSignal.timeout(5000) }).then(x => x.json()).catch(() => null);
    if (!r.ok) avisoPermisos(SRV, r);
    else if (ver && ver.archivos === 'error') console.log('[AVISO] El servidor no puede leer sus códigos en ' + SRV + '. Vuelve a ejecutar este instalador.');
    else ok('Códigos del servidor protegidos (solo sistema y administradores)');
  }
  ok('Servidor en marcha en este equipo (versión ' + v + ', puerto ' + puerto + ')');

  // 3. Tailscale: sesión iniciada y modo desatendido (sigue activo aunque nadie inicie sesión en Windows)
  if (!U.SIM && !existsSync(U.TAILSCALE)) fallo('Tailscale no está instalado. Descárgalo de https://tailscale.com/download/windows y vuelve a ejecutar el instalador.');
  let ts = U.tailscaleEstado();
  if (ts.estado !== 'Running') {
    console.log('\nInicia sesión en Tailscale: si no se abre el navegador, abre el enlace que aparece abajo (cuenta gratuita; puedes entrar con Google, Microsoft o GitHub).');
    U.run(U.TAILSCALE, ['up', '--unattended'], { eco: true });
    ts = U.tailscaleEstado();
  } else U.run(U.TAILSCALE, ['set', '--unattended']);
  if (ts.estado !== 'Running') fallo('Tailscale no ha iniciado sesión (estado: ' + ts.estado + '). Vuelve a ejecutar el instalador.');
  ok('Tailscale conectado como ' + ts.dns);

  // 4. Publicación en Internet: la hace el acceso propio de UCO (tarea «GestorUCO Acceso Tailscale»,
  //    nombres acceso-servidor-uco y desktop-g5s6ch9). El Funnel del PC NO se toca: lo usa otro programa (KSP).
  if (puerto !== 8787) console.log('[AVISO] El servidor ha quedado en el puerto ' + puerto + ' (no en el 8787 que usa el acceso propio de UCO). Avisa antes de seguir.');
  const dominio = ts.dns.slice(ts.dns.indexOf('.') + 1);
  // Si un instalador anterior cambió el Funnel del PC, se ofrece dejarlo como estaba (copia: tailscale-antes.json)
  const antesF = join(U.BASE, 'tailscale-antes.json');
  if (!U.SIM && existsSync(antesF)) {
    let antes = null; try { antes = JSON.parse(readFileSync(antesF, 'utf8').replace(/^\uFEFF/, '')); } catch { }
    const ahoraTxt = U.run(U.TAILSCALE, ['serve', 'status', '--json']).out;
    let ahora = null; try { ahora = JSON.parse(ahoraTxt); } catch { }
    const raiz = o => { try { const w = Object.values(o.Web || {})[0]; return w && w.Handlers && w.Handlers['/'] && w.Handlers['/'].Proxy; } catch { return null; } };
    const destAntes = antes && raiz(antes), destAhora = ahora && raiz(ahora);
    if (destAntes && destAntes !== destAhora) {
      console.log('\n[AVISO] El Funnel de este PC (' + ts.dns + ') apunta ahora a ' + (destAhora || 'nada') + ',');
      console.log('        pero antes apuntaba a ' + destAntes + ' (el panel de encendido de KSP).');
      const r = await preguntar('¿Dejarlo como estaba, apuntando a ' + destAntes + '? Afecta al acceso de KSP. (S/n): ');
      if (!/^n/i.test(r)) {
        const f = U.run(U.TAILSCALE, ['funnel', '--bg', destAntes], { eco: true });
        if (f.code === 0) ok('Funnel del PC restaurado: https://' + ts.dns + '/ → ' + destAntes);
        else console.log('[AVISO] No se pudo restaurar: ' + f.out.trim());
      } else console.log('No se ha cambiado el Funnel del PC.');
    } else if (destAntes) ok('El Funnel del PC (KSP) sigue como estaba: ' + destAntes);
  }
  const url = 'https://acceso-servidor-uco.' + dominio + '/';
  console.log('\nComprobando la dirección de UCO (puede tardar hasta un minuto)…');
  const pub = await U.esperar(() => U.salud(process.env.UCO_URL_PRUEBA || url, 8000), U.SIM ? 10 : 20, 3000);
  if (pub) ok('Responde: ' + url + ' (y https://desktop-g5s6ch9.' + dominio + '/)');
  else console.log('[AVISO] ' + url + ' todavía no responde. Comprueba que la tarea «GestorUCO Acceso Tailscale» está en marcha.');

  // 5. Evitar la suspensión del equipo enchufado: solo con permiso (respuesta en opciones.json o pregunta)
  let evitar = OPC.evitarSuspension;
  if (typeof evitar !== 'boolean') evitar = U.SIM ? false : !/^n/i.test(await preguntar('\n¿Evitar que este PC se suspenda cuando está enchufado? Así el servidor sigue disponible. (S/n): '));
  if (evitar) {
    const r = U.run(U.POWERCFG, ['/change', 'standby-timeout-ac', '0']);
    if (r.code === 0) ok('Suspensión desactivada con el PC enchufado'); else console.log('[AVISO] No se pudo desactivar la suspensión: ' + r.out.trim());
  } else console.log('[--] Suspensión del equipo sin cambios');

  const activo = await U.centralActivo(U.local(puerto));
  writeFileSync(U.RUTAS.direccion, [
    'Servidor central del Gestor de Emergencias UCO', '', 'Dirección: ' + url, '',
    'La aplicación ya conoce esta dirección: no hay que escribirla en ningún dispositivo.', '',
    'Primera vez (una sola vez para toda la organización): en la aplicación, Sistema → Servidor central',
    '→ «Activar el servidor central», con el código de administración. Para verlo, ejecuta',
    U.BASE + '\\MOSTRAR-CODIGO-ADMIN.bat (pide permisos de administrador).', '',
    'Después, en cada dispositivo basta con abrir la aplicación e iniciar sesión.', '',
    'Datos (haz copia de esta carpeta): ' + U.RUTAS.datos, 'Registro: ' + U.RUTAS.registro, ''].join('\r\n'));
  U.linea();
  console.log('SERVIDOR INSTALADO\n');
  console.log('  Dirección:  ' + url + '   (la aplicación ya la conoce)');
  if (activo) console.log('  Servidor central activo: ' + (activo.nombre || 'sí') + '. En cada dispositivo basta con iniciar sesión.\n');
  else {
    console.log('  Falta activar el servidor central (una sola vez): en la aplicación,');
    console.log('  Sistema → Servidor central → «Activar», con el código de administración.');
    console.log('  Para verlo: ' + U.BASE + '\\MOSTRAR-CODIGO-ADMIN.bat\n');
  }
  console.log('  Este PC debe estar encendido y con Internet durante los preventivos.');
  console.log('  Si se apaga, los dispositivos siguen trabajando y se sincronizan al volver.');
  console.log('  Instrucciones guardadas en ' + U.RUTAS.direccion);
  U.linea();
}

main().catch(e => fallo(e && e.message ? e.message : String(e)));
