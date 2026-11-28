// Acceso Tailscale propio del Gestor de Emergencias UCO.
//
// Publica el servidor de sincronización (que solo escucha en 127.0.0.1) con nombres de Tailscale
// propios, independientes del nombre del PC. Cada nombre es un nodo Tailscale integrado (tsnet)
// con su propio Funnel en el puerto 443, así que no comparte ni modifica la configuración de
// Tailscale del PC (ni su nombre ni sus Funnel, que pueden usar otros programas).
//
//	acceso-uco.exe                 funcionamiento normal (lo arranca la tarea programada)
//	acceso-uco.exe -alta           inicio de sesión de los nodos (una sola vez, con ventana)
//
// Opciones: -dir (estado de los nodos), -destino (servidor local), -nombres (lista separada por comas).
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"tailscale.com/tsnet"
)

const version = "1.0.0"

var (
	dirBase  = flag.String("dir", defaultDir(), "carpeta donde se guarda el estado de cada nodo")
	destino  = flag.String("destino", "http://127.0.0.1:8787", "servidor de sincronización local")
	nombres  = flag.String("nombres", "acceso-servidor-uco,desktop-g5s6ch9", "nombres de Tailscale, separados por comas")
	alta     = flag.Bool("alta", false, "iniciar sesión de los nodos en Tailscale y salir")
	sinAbrir = flag.Bool("no-abrir", false, "en -alta, no abrir el navegador automáticamente")
)

func defaultDir() string {
	if pd := os.Getenv("ProgramData"); pd != "" {
		return filepath.Join(pd, "GestorUCO", "acceso-tailscale")
	}
	return "acceso-tailscale"
}

func main() {
	flag.Parse()
	objetivo, err := url.Parse(*destino)
	if err != nil || objetivo.Scheme != "http" || !esLocal(objetivo.Hostname()) {
		fatal("el destino debe ser http://127.0.0.1:<puerto> (solo se publica el servidor de este equipo)")
	}
	lista := listaNombres(*nombres)
	if len(lista) == 0 {
		fatal("no hay nombres que publicar")
	}
	if err := os.MkdirAll(*dirBase, 0o700); err != nil {
		fatal("no se puede crear " + *dirBase + ": " + err.Error())
	}
	// Los mensajes internos de Tailscale van al registro general, no a la pantalla
	log.SetOutput(registro("general"))
	if *alta {
		os.Exit(darDeAlta(lista))
	}
	servir(lista, objetivo)
}

func esLocal(h string) bool { return h == "127.0.0.1" || h == "localhost" || h == "::1" }

func listaNombres(s string) []string {
	var out []string
	for _, n := range strings.Split(s, ",") {
		n = strings.ToLower(strings.TrimSpace(n))
		if n == "" {
			continue
		}
		for _, c := range n {
			if !(c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-') {
				fatal("nombre no válido: " + n)
			}
		}
		out = append(out, n)
	}
	return out
}

func fatal(msg string) { fmt.Fprintln(os.Stderr, "ERROR: "+msg); os.Exit(1) }

// registro abre el registro del nodo; si supera 5 MB se guarda como .old y se empieza otro.
func registro(nombre string) io.Writer {
	p := filepath.Join(*dirBase, nombre+".log")
	if fi, err := os.Stat(p); err == nil && fi.Size() > 5<<20 {
		_ = os.Rename(p, p+".old")
	}
	f, err := os.OpenFile(p, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return io.Discard
	}
	return f
}

func nuevoNodo(nombre string, w io.Writer) *tsnet.Server {
	l := log.New(w, "", log.LstdFlags)
	return &tsnet.Server{
		Hostname: nombre,
		Dir:      filepath.Join(*dirBase, nombre),
		Logf:     func(f string, a ...any) { l.Printf(f, a...) },
		UserLogf: func(f string, a ...any) { l.Printf("[aviso] "+f, a...) },
	}
}

// ---------------------------------------------------------------- alta (una sola vez)

func darDeAlta(lista []string) int {
	fmt.Printf("Acceso Tailscale de UCO %s · inicio de sesión de %d nombre(s)\n\n", version, len(lista))
	fallos := 0
	for _, n := range lista {
		if err := altaNodo(n); err != nil {
			fmt.Printf("  [ERROR] %s: %v\n\n", n, err)
			fallos++
		}
	}
	if fallos > 0 {
		return 1
	}
	return 0
}

func altaNodo(nombre string) error {
	// Sin Close: en Windows puede quedarse esperando; el proceso termina con os.Exit al acabar el alta
	// y el estado del nodo ya está guardado en disco en cuanto inicia sesión.
	s := nuevoNodo(nombre, registro(nombre))
	if err := s.Start(); err != nil {
		return err
	}
	lc, err := s.LocalClient()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Minute)
	defer cancel()
	urlMostrada := ""
	for {
		st, err := lc.StatusWithoutPeers(ctx)
		if err != nil {
			if ctx.Err() != nil {
				return errors.New("no se completó el inicio de sesión en 15 minutos")
			}
			time.Sleep(time.Second)
			continue
		}
		if st.BackendState == "Running" && st.Self != nil {
			dns := strings.TrimSuffix(st.Self.DNSName, ".")
			fmt.Printf("  [OK] %s conectado como %s\n", nombre, dns)
			if !strings.HasPrefix(dns, nombre+".") {
				fmt.Printf("  [AVISO] Tailscale le ha dado otro nombre (%s): ya hay un equipo llamado «%s».\n", dns, nombre)
			}
			// Comprueba que este nodo puede usar Funnel en el 443 (prepara también el certificado)
			ln, err := s.ListenFunnel("tcp", ":443")
			if err != nil {
				return fmt.Errorf("Funnel no disponible para este nodo: %v", err)
			}
			ln.Close()
			fmt.Printf("  [OK] Funnel permitido: https://%s/\n\n", dns)
			return nil
		}
		if st.AuthURL != "" && st.AuthURL != urlMostrada {
			urlMostrada = st.AuthURL
			fmt.Printf("  Nombre «%s»: autoriza este equipo en Tailscale con tu cuenta.\n", nombre)
			fmt.Printf("  Si no se abre solo, abre este enlace en el navegador:\n    %s\n", st.AuthURL)
			if !*sinAbrir {
				abrirNavegador(st.AuthURL)
			}
			fmt.Println("  Esperando la autorización…")
		}
		select {
		case <-ctx.Done():
			return errors.New("no se completó el inicio de sesión en 15 minutos")
		case <-time.After(time.Second):
		}
	}
}

func abrirNavegador(u string) {
	if !strings.HasPrefix(u, "https://login.tailscale.com/") {
		return // solo se abren enlaces de inicio de sesión de Tailscale
	}
	if runtime.GOOS == "windows" {
		_ = exec.Command("rundll32", "url.dll,FileProtocolHandler", u).Start()
	}
}

// ---------------------------------------------------------------- funcionamiento normal

func servir(lista []string, objetivo *url.URL) {
	proxy := &httputil.ReverseProxy{
		Rewrite: func(r *httputil.ProxyRequest) {
			r.SetURL(objetivo)
			r.Out.Host = r.In.Host // el servidor ve el nombre público con el que se le llama
			r.SetXForwarded()
			r.Out.Header.Set("X-Forwarded-Proto", "https")
		},
		FlushInterval: -1,
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.WriteHeader(http.StatusBadGateway)
			_, _ = w.Write([]byte(`{"ok":false,"error":"servidor UCO no disponible en este equipo"}`))
		},
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()

	var wg sync.WaitGroup
	for _, n := range lista {
		wg.Add(1)
		go func(nombre string) {
			defer wg.Done()
			mantener(ctx, nombre, proxy)
		}(n)
	}
	wg.Wait()
}

// mantener publica un nombre y, si algo falla, vuelve a intentarlo con espera creciente.
func mantener(ctx context.Context, nombre string, h http.Handler) {
	w := registro(nombre)
	l := log.New(w, "", log.LstdFlags)
	espera := 5 * time.Second
	for ctx.Err() == nil {
		inicio := time.Now()
		err := publicar(ctx, nombre, h, w)
		if ctx.Err() != nil {
			return
		}
		l.Printf("[acceso-uco] %s detenido: %v; nuevo intento en %s", nombre, err, espera)
		if time.Since(inicio) > 10*time.Minute {
			espera = 5 * time.Second
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(espera):
		}
		if espera < 5*time.Minute {
			espera *= 2
		}
	}
}

func publicar(ctx context.Context, nombre string, h http.Handler, w io.Writer) error {
	s := nuevoNodo(nombre, w)
	defer s.Close()
	upCtx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	st, err := s.Up(upCtx)
	cancel()
	if err != nil {
		return fmt.Errorf("sin conexión a Tailscale (¿falta ejecutar el alta?): %w", err)
	}
	ln, err := s.ListenFunnel("tcp", ":443")
	if err != nil {
		return fmt.Errorf("Funnel: %w", err)
	}
	dns := ""
	if st.Self != nil {
		dns = strings.TrimSuffix(st.Self.DNSName, ".")
	}
	log.New(w, "", log.LstdFlags).Printf("[acceso-uco %s] publicado https://%s/ → %s", version, dns, *destino)
	srv := &http.Server{
		Handler:           h,
		ReadHeaderTimeout: 20 * time.Second,
		IdleTimeout:       2 * time.Minute,
		MaxHeaderBytes:    64 << 10,
		ErrorLog:          log.New(w, "[http] ", log.LstdFlags),
	}
	go func() { <-ctx.Done(); _ = srv.Close() }()
	err = srv.Serve(ln)
	if errors.Is(err, http.ErrServerClosed) || errors.Is(err, net.ErrClosed) {
		return ctx.Err()
	}
	return err
}
