package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"testing"
)

func TestProxyConservaHostYCabeceras(t *testing.T) {
	var got *http.Request
	back := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { got = r; io.WriteString(w, `{"ok":true}`) }))
	defer back.Close()
	u, _ := url.Parse(back.URL)
	p := &httputil.ReverseProxy{Rewrite: func(r *httputil.ProxyRequest) { r.SetURL(u); r.Out.Host = r.In.Host; r.SetXForwarded(); r.Out.Header.Set("X-Forwarded-Proto", "https") }}
	front := httptest.NewServer(p)
	defer front.Close()
	req, _ := http.NewRequest("GET", front.URL+"/api/v1/salud?x=1", nil)
	req.Host = "acceso-servidor-uco.tailb6d0d2.ts.net"
	res, err := http.DefaultClient.Do(req)
	if err != nil { t.Fatal(err) }
	b, _ := io.ReadAll(res.Body)
	if string(b) != `{"ok":true}` || got.Host != req.Host || got.URL.RequestURI() != "/api/v1/salud?x=1" || got.Header.Get("X-Forwarded-Proto") != "https" || got.Header.Get("X-Forwarded-For") == "" {
		t.Fatalf("mal reenviado: host=%s uri=%s h=%v", got.Host, got.URL.RequestURI(), got.Header)
	}
}

func TestNombres(t *testing.T) {
	l := listaNombres(" Acceso-Servidor-UCO , desktop-g5s6ch9,")
	if len(l) != 2 || l[0] != "acceso-servidor-uco" || l[1] != "desktop-g5s6ch9" { t.Fatal(l) }
	if !esLocal("127.0.0.1") || esLocal("192.168.1.10") { t.Fatal("esLocal") }
}
