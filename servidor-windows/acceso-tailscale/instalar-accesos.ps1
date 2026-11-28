# Gestor de Emergencias UCO · Accesos propios y arranque automático
#
# Qué hace (y qué NO hace):
#  - Publica el servidor UCO con nombres de Tailscale propios: acceso-servidor-uco (principal)
#    y desktop-g5s6ch9 (el de siempre, para que los dispositivos actuales vuelvan a sincronizar).
#    Usa nodos integrados propios: NO cambia el nombre del PC ni sus Funnel (el de KSP sigue igual).
#  - Deja el servidor UCO, su acceso y Tailscale preparados para arrancar solos tras reiniciar.
#  - Encendido de KSP: solo con tu confirmación expresa en pantalla.
#  - No borra datos ni reinstala el servidor UCO.
$ErrorActionPreference = 'Continue'   # Windows PowerShell 5.1 trata como fallo cualquier aviso de un programa externo con 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$Base     = Join-Path $env:ProgramData 'GestorUCO'
$DirAcc   = Join-Path $Base 'acceso-tailscale'
$Exe      = Join-Path $DirAcc 'acceso-uco.exe'
$TS       = Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe'
$TareaUCO = 'GestorUCO Servidor'
$TareaAcc = 'GestorUCO Acceso Tailscale'
$TareaKSP = 'KSP Encendido servidor'
$Nombres  = 'acceso-servidor-uco,desktop-g5s6ch9'
$Aqui     = Split-Path -Parent $MyInvocation.MyCommand.Path

function Linea { Write-Host ('─' * 64) }
function OK($t)    { Write-Host "[OK] $t" -ForegroundColor Green }
function Aviso($t) { Write-Host "[AVISO] $t" -ForegroundColor Yellow }
function Fallo($t) { Write-Host "[ERROR] $t" -ForegroundColor Red; Stop-Transcript | Out-Null; Read-Host 'Pulsa Intro para cerrar'; exit 1 }
function Pregunta($t) { do { $r = (Read-Host "$t [S/N]").Trim().ToUpper() } until ($r -in 'S','N'); return $r -eq 'S' }
function Salud($url) {
  try { $j = Invoke-RestMethod -Uri ($url.TrimEnd('/') + '/api/v1/salud') -TimeoutSec 8 -UseBasicParsing
        if ($j.ok -and $j.servicio -eq 'gestor-emergencias-uco') { return $j.version } } catch {}
  return $null
}
function TsJson($args2) { $o = & $TS @args2 2>$null; if ($LASTEXITCODE -ne 0) { return $null }; return ($o -join "`n") }
function DeJson($t) { if (-not $t) { return $null }; try { return ($t | ConvertFrom-Json) } catch { return $null } }
function Xml-Esc($s) { [Security.SecurityElement]::Escape([string]$s) }
# Tarea programada a partir de XML (UTF-16, como espera el Programador de tareas)
function Crear-Tarea($nombre, $xml) {
  $f = Join-Path $env:TEMP ("tarea-" + [guid]::NewGuid().ToString('N') + '.xml')
  [IO.File]::WriteAllText($f, $xml, [Text.Encoding]::Unicode)
  $o = & schtasks.exe /Create /TN $nombre /XML $f /F 2>&1; $c = $LASTEXITCODE; Remove-Item $f -Force
  if ($c -ne 0) { Fallo "No se pudo crear la tarea «$nombre»: $o" }
}
function Xml-Tarea($desc, $comando, $argumentos, $dirTrabajo, $principal, $disparador, $retraso) {
@"
<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>$(Xml-Esc $desc)</Description></RegistrationInfo>
  <Triggers>$disparador</Triggers>
  <Principals><Principal id="Author">$principal<RunLevel>HighestAvailable</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings><StopOnIdleEnd>false</StopOnIdleEnd><RestartOnIdle>false</RestartOnIdle></IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>7</Priority>
    <RestartOnFailure><Interval>PT1M</Interval><Count>999</Count></RestartOnFailure>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>$(Xml-Esc $comando)</Command>
      <Arguments>$(Xml-Esc $argumentos)</Arguments>
      <WorkingDirectory>$(Xml-Esc $dirTrabajo)</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
"@
}
$SYSTEM = '<UserId>S-1-5-18</UserId>'
function Arranque($retraso) { "<BootTrigger><Enabled>true</Enabled><Delay>$retraso</Delay></BootTrigger>" }

New-Item -ItemType Directory -Force -Path $Base | Out-Null
Start-Transcript -Path (Join-Path $Base 'instalar-accesos.log') -Append | Out-Null
Linea; Write-Host 'Gestor de Emergencias UCO · Accesos propios y arranque automático'; Linea

# ── 0. Comprobaciones previas (solo lectura) ──────────────────────────────────────
if (-not (Test-Path $TS)) { Fallo 'Tailscale no está instalado en este equipo.' }
if (-not (Test-Path (Join-Path $Aqui 'acceso-uco.exe'))) { Fallo 'Falta acceso-uco.exe: descomprime el ZIP completo y ejecuta el .bat desde esa carpeta.' }
$puerto = 8787
$arr = Join-Path $Base 'arrancar.cmd'
if (Test-Path $arr) { $m = [regex]::Match((Get-Content $arr -Raw), '--port (\d+)'); if ($m.Success) { $puerto = [int]$m.Groups[1].Value } }
$vLocal = Salud "http://127.0.0.1:$puerto"
if ($vLocal) { OK "Servidor UCO funcionando en este equipo (versión $vLocal, puerto $puerto)" }
else { Aviso "El servidor UCO no responde ahora en el puerto $puerto. Se configura igualmente; arrancará con su tarea." }

$st = DeJson (TsJson @('status','--json'))
if (-not $st -or $st.BackendState -ne 'Running') { Fallo 'Tailscale no está conectado en este equipo.' }
$nombrePC = ($st.Self.DNSName).TrimEnd('.')
$serveAntes = TsJson @('serve','status','--json')
OK "Tailscale del PC: $nombrePC (no se modifica)"
Set-Content -Path (Join-Path $Base 'tailscale-antes.json') -Value $serveAntes -Encoding UTF8

# ── 1. Arranque automático del servidor UCO ───────────────────────────────────────
Linea; Write-Host '1. Servidor UCO'
$t = Get-ScheduledTask -TaskName $TareaUCO -ErrorAction SilentlyContinue
if ($t) { OK "La tarea «$TareaUCO» ya existe (estado: $($t.State)). No se cambia." }
elseif (-not (Test-Path $arr)) { Aviso "No existe $($arr): no se puede crear el arranque sin reinstalar. Avísame y lo vemos." }
else {
  $xmlUCO = Join-Path $Base 'tarea.xml'
  if (Test-Path $xmlUCO) { $o = & schtasks.exe /Create /TN $TareaUCO /XML $xmlUCO /F 2>&1; if ($LASTEXITCODE -ne 0) { Fallo "No se pudo crear la tarea: $o" } }
  else {
    $cmd = Join-Path $env:SystemRoot 'System32\cmd.exe'
    Crear-Tarea $TareaUCO (Xml-Tarea "Servidor de sincronización del Gestor de Emergencias UCO" $cmd "/c `"$arr`"" $Base $SYSTEM (Arranque 'PT30S'))
  }
  OK "Tarea «$TareaUCO» creada: arrancará al encender el equipo (no se reinicia ahora el servidor)."
}

# ── 2. Tailscale siempre activo (solo si hace falta, con tu permiso) ──────────────
Linea; Write-Host '2. Tailscale tras reiniciar'
$svc = Get-Service -Name Tailscale -ErrorAction SilentlyContinue
if ($svc -and $svc.StartType -ne 'Automatic') {
  Aviso "El servicio de Tailscale no arranca solo (tipo: $($svc.StartType)). Afecta también al acceso de KSP (lo mejora)."
  if (Pregunta '¿Poner Tailscale en arranque automático?') { Set-Service -Name Tailscale -StartupType Automatic; OK 'Tailscale arrancará con el equipo.' }
} else { OK 'El servicio de Tailscale arranca con el equipo.' }
$prefs = DeJson (TsJson @('debug','prefs'))
if ($prefs -and -not $prefs.ForceDaemon) {
  Aviso 'Tailscale no está en «modo desatendido»: tras reiniciar no se conecta hasta que alguien inicie sesión en Windows.'
  Write-Host '  Activarlo mantiene conectados también el acceso de KSP. No cambia nombres ni Funnel.'
  if (Pregunta '¿Activar el modo desatendido de Tailscale?') { & $TS set --unattended=true; if ($LASTEXITCODE -eq 0) { OK 'Modo desatendido activado.' } else { Aviso 'No se pudo activar: hazlo desde el icono de Tailscale → Preferences → Run unattended.' } }
} elseif ($prefs) { OK 'Tailscale está en modo desatendido.' }

# ── 3. Acceso propio de UCO (nodos integrados, independientes del PC) ─────────────
Linea; Write-Host '3. Acceso propio del servidor UCO'
if (Get-ScheduledTask -TaskName $TareaAcc -ErrorAction SilentlyContinue) { Stop-ScheduledTask -TaskName $TareaAcc -ErrorAction SilentlyContinue; Start-Sleep 2 }
Get-Process -Name 'acceso-uco' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force -Path $DirAcc -ErrorAction Stop | Out-Null
Copy-Item (Join-Path $Aqui 'acceso-uco.exe') $Exe -Force -ErrorAction Stop
Unblock-File $Exe
# Solo SYSTEM y Administradores pueden leer las claves de los nodos
& icacls.exe $DirAcc /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
$argAcc = "-dir `"$DirAcc`" -destino http://127.0.0.1:$puerto -nombres $Nombres"
Write-Host ''
Write-Host 'Se abrirá el navegador una vez por cada nombre (2 veces). En cada página:'
$cuenta = ''; try { $cuenta = $st.User.PSObject.Properties[[string]$st.Self.UserID].Value.LoginName } catch {}
Write-Host "  · entra con la MISMA cuenta de Tailscale que este PC ($cuenta)"
Write-Host '  · pulsa «Connect» para añadir el equipo.'
Write-Host ''
# Con el operador & solo se espera a acceso-uco.exe (Start-Process -Wait esperaría también al navegador que abre)
& $Exe -alta -dir $DirAcc -destino "http://127.0.0.1:$puerto" -nombres $Nombres
if ($LASTEXITCODE -ne 0) { Fallo 'No se completó el alta de los nombres en Tailscale. Vuelve a ejecutar este instalador.' }
Crear-Tarea $TareaAcc (Xml-Tarea "Acceso Tailscale propio del servidor UCO (acceso-servidor-uco y desktop-g5s6ch9). Estado en $DirAcc" $Exe $argAcc $DirAcc $SYSTEM (Arranque 'PT45S'))
Start-ScheduledTask -TaskName $TareaAcc
OK "Tarea «$TareaAcc» creada y en marcha: arrancará al encender el equipo."
Write-Host 'Comprobando las direcciones (puede tardar hasta 1 minuto)...'
$dominio = $nombrePC.Substring($nombrePC.IndexOf('.') + 1)
$resultado = @{}
foreach ($n in $Nombres.Split(',')) {
  $u = "https://$n.$dominio"; $v = $null
  for ($i = 0; $i -lt 30 -and -not $v; $i++) { Start-Sleep 3; $v = Salud $u }
  $resultado[$n] = $v
  if ($v) { OK "$u responde (UCO $v)" } else { Aviso "$u todavía no responde. Revisa $DirAcc\$n.log" }
}

# ── 4. Encendido del servidor KSP (solo con tu confirmación) ──────────────────────
Linea; Write-Host '4. Encendido del servidor KSP'
$con = Get-NetTCPConnection -State Listen -LocalPort 8901 -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $con) { Aviso 'No hay nada escuchando en el puerto 8901 ahora mismo: no se puede saber qué programa es. No se toca.' }
else {
  $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$($con.OwningProcess)"
  $cl = $proc.CommandLine
  Write-Host "  Programa: $($proc.ExecutablePath)"
  Write-Host "  Orden:    $cl"
  $script = ([regex]::Match($cl, '(?i)-File\s+"?([^"]+?\.ps1)"?(\s|$)')).Groups[1].Value
  $clave = if ($script) { $script } else { $cl }
  $ya = Get-ScheduledTask -ErrorAction SilentlyContinue | Where-Object { ($_.Actions | ForEach-Object { "$($_.Execute) $($_.Arguments)" }) -match [regex]::Escape($clave) }
  $inicio = @("$env:ProgramData\Microsoft\Windows\Start Menu\Programs\Startup", [Environment]::GetFolderPath('Startup')) | ForEach-Object { Get-ChildItem $_ -File -ErrorAction SilentlyContinue }
  $hoja = [regex]::Escape((Split-Path $clave -Leaf))
  $enInicio = @($inicio | Where-Object { $_.Name -match $hoja -or ([Text.Encoding]::Unicode.GetString([IO.File]::ReadAllBytes($_.FullName)) -match $hoja) })
  foreach ($k in 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run','HKLM:\Software\Microsoft\Windows\CurrentVersion\Run') {
    $v = Get-ItemProperty $k -ErrorAction SilentlyContinue
    if ($v) { $v.PSObject.Properties | Where-Object { "$($_.Value)" -match $hoja } | ForEach-Object { $enInicio += [pscustomobject]@{ Name = "registro: $($_.Name)" } } }
  }
  # Tareas que podrían ser ya el arranque de KSP aunque usen otra orden (un .bat, otro script…)
  $padre = Get-CimInstance Win32_Process -Filter "ProcessId=$($proc.ParentProcessId)" -ErrorAction SilentlyContinue
  $sosp = @(Get-ScheduledTask -ErrorAction SilentlyContinue | Where-Object { $_.TaskName -ne $TareaKSP -and ("$($_.TaskName) $(($_.Actions | ForEach-Object { "$($_.Execute) $($_.Arguments)" }) -join ' ')" -match '(?i)ksp|encendido|lmp|8901') })
  if ($ya) { OK "Ya arranca solo con la tarea «$($ya[0].TaskName)». No se cambia." }
  elseif ($sosp.Count -gt 0) {
    Aviso "Hay tareas que parecen de KSP: $(($sosp | ForEach-Object TaskName) -join ', '). Para no duplicar el arranque, no se crea otra."
    Write-Host '  Dime cómo se llaman y lo reviso contigo.'
  }
  elseif ($enInicio) { OK "Ya arranca solo desde la carpeta Inicio ($($enInicio[0].Name)). No se cambia." }
  else {
    if ($padre) { Write-Host "  Lo arrancó: $($padre.Name) $($padre.CommandLine)" }
    $owner = Invoke-CimMethod -InputObject $proc -MethodName GetOwner
    $usuario = "$($owner.Domain)\$($owner.User)"
    Aviso 'Ahora mismo NO arranca solo al reiniciar. Opciones:'
    Write-Host "  [1] Al encender el equipo, sin iniciar sesión (cuenta del sistema). Funciona tras cualquier reinicio,"
    Write-Host '      pero el script se ejecutaría con otra cuenta: si usa rutas de tu usuario podría comportarse distinto.'
    Write-Host "  [2] Al iniciar sesión $usuario, exactamente como funciona ahora. Tras reiniciar hay que entrar en Windows."
    Write-Host '  [N] No tocar nada de KSP.'
    do { $op = (Read-Host 'Elige 1, 2 o N').Trim().ToUpper() } until ($op -in '1','2','N')
    if ($op -ne 'N') {
      $exeK = $proc.ExecutablePath
      if ($cl.StartsWith('"')) { $argK = $cl.Substring($cl.IndexOf('"', 1) + 1).Trim() }
      else { $sp = $cl.IndexOf(' '); $argK = $(if ($sp -ge 0) { $cl.Substring($sp + 1).Trim() } else { '' }) }
      $dirK = if ($script) { Split-Path $script -Parent } else { Split-Path $exeK -Parent }
      if ($op -eq '1') { $princ = $SYSTEM; $disp = Arranque 'PT60S' }
      else { $princ = "<UserId>$(Xml-Esc $usuario)</UserId><LogonType>InteractiveToken</LogonType>"; $disp = "<LogonTrigger><Enabled>true</Enabled><UserId>$(Xml-Esc $usuario)</UserId><Delay>PT30S</Delay></LogonTrigger>" }
      Crear-Tarea $TareaKSP (Xml-Tarea 'Encendido del servidor KSP (creada por el instalador de accesos de UCO, sin cambiar el script)' $exeK $argK $dirK $princ $disp)
      OK "Tarea «$TareaKSP» creada (opción $op). No se ha reiniciado el script que está funcionando."
    } else { OK 'No se ha tocado nada de KSP.' }
  }
}

# ── 5. Comprobación final: lo de KSP sigue igual ──────────────────────────────────
Linea; Write-Host '5. Comprobación final'
$serveDespues = TsJson @('serve','status','--json')
$st2 = DeJson (TsJson @('status','--json'))
if ($serveDespues -eq $serveAntes -and ($st2.Self.DNSName).TrimEnd('.') -eq $nombrePC) { OK "Nombre del PC y Funnel sin cambios ($nombrePC): el acceso de KSP sigue igual." }
else { Aviso 'La configuración de Tailscale del PC ha cambiado durante la instalación. Revisa tailscale-antes.json.' }
foreach ($n in $Nombres.Split(',')) { if ($resultado[$n]) { OK "UCO: https://$n.$dominio/" } else { Aviso "UCO: https://$n.$dominio/ aún no responde" } }
Linea
Write-Host 'IMPORTANTE (una vez): en https://login.tailscale.com/admin/machines abre los equipos'
Write-Host '«acceso-servidor-uco» y «desktop-g5s6ch9» → ⋯ → «Disable key expiry».'
Write-Host 'Si no, Tailscale los desconectará dentro de unos meses.'
Linea
Stop-Transcript | Out-Null
Read-Host 'Pulsa Intro para cerrar'
