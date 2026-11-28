# Acceso Tailscale propio del servidor UCO

## Motivo
El 28/11/2026 otro proyecto del mismo PC (encendido del servidor KSP) renombró el equipo en Tailscale
(`desktop-g5s6ch9` → `encendido-servidor-ksp`) y ocupó el Funnel del puerto 443 (→ `127.0.0.1:8901`).
La app y los preventivos guardan la dirección `https://desktop-g5s6ch9.tailb6d0d2.ts.net`
(`SERVIDOR_CENTRAL`, `centralMeta.server` y `meta.server` de cada preventivo), así que dejaron de sincronizar.

## Solución
`acceso-uco.exe` (Go + `tailscale.com/tsnet`) crea nodos Tailscale propios dentro del proceso, cada uno
con su nombre y su Funnel en el 443, y reenvía todo a `http://127.0.0.1:8787`:

| Nombre | Uso |
|---|---|
| `acceso-servidor-uco` | Nombre propio de UCO (principal) |
| `desktop-g5s6ch9` | Dirección guardada por la app y los preventivos: los dispositivos vuelven a sincronizar sin cambios |

No usa ni modifica el Tailscale del PC (nombre, Funnel, preferencias), por lo que el acceso de KSP no cambia.
Puerto 443 en ambos: HTTPS estándar, sin `:puerto` en la dirección y no lo bloquean redes móviles ni de empresa.

## Instalación
`instalar-accesos.bat` (administrador): alta de los dos nombres (inicio de sesión en el navegador),
tarea `GestorUCO Acceso Tailscale` (SYSTEM, al arrancar, reintentos), tarea `GestorUCO Servidor` si
falta (desde `tarea.xml`/`arrancar.cmd` existentes, sin reinstalar), comprobación de Tailscale
desatendido y, solo con confirmación, arranque del encendido de KSP. Compara `tailscale serve status`
antes y después para demostrar que lo del PC no cambia.

Estado y registros: `C:\ProgramData\GestorUCO\acceso-tailscale\` (solo SYSTEM y Administradores).
Hay que desactivar la caducidad de clave de los dos equipos en el panel de Tailscale.

## Compilar
`GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags "-s -w" -o acceso-uco.exe .` · pruebas: `go test ./...`

## Pendiente (diseño, no implementado)
Lista de servidores con conmutación en la app (p. ej. un segundo acceso por Cloudflare Tunnel): la
dirección del servidor forma parte de los metadatos de cada preventivo y del espacio central, así que
cambiarla exige una migración de esos metadatos y pruebas de sincronización; se propondrá aparte.
