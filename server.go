package main

import (
	"crypto/subtle"
	"embed"
	"encoding/json"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

//go:embed index.html app.js style.css manifest.json
var embeddedWebFS embed.FS

type MonitorInfo struct {
	Index   int    `json:"index"`
	Name    string `json:"name"`
	X       int    `json:"x"`
	Y       int    `json:"y"`
	Width   int    `json:"width"`
	Height  int    `json:"height"`
	Primary bool   `json:"primary"`
}

type Envelope struct {
	Type         string        `json:"type"`
	HostID       string        `json:"host_id,omitempty"`
	Password     string        `json:"password,omitempty"`
	Hostname     string        `json:"hostname,omitempty"`
	OS           string        `json:"os,omitempty"`
	SessionID    string        `json:"session_id,omitempty"`
	ControllerID string        `json:"controller_id,omitempty"`
	DeviceName   string        `json:"device_name,omitempty"`
	Message      string        `json:"message,omitempty"`
	Monitors     []MonitorInfo `json:"monitors,omitempty"`
	MonitorIndex int           `json:"monitor_index,omitempty"`
	Quality      int           `json:"quality,omitempty"`
	MaxWidth     int           `json:"max_width,omitempty"`
	FPS          int           `json:"fps,omitempty"`
	Action       string        `json:"action,omitempty"`
	Button       string        `json:"button,omitempty"`
	X            float64       `json:"x,omitempty"`
	Y            float64       `json:"y,omitempty"`
	DeltaX       int           `json:"delta_x,omitempty"`
	DeltaY       int           `json:"delta_y,omitempty"`
	Key          string        `json:"key,omitempty"`
	Code         string        `json:"code,omitempty"`
	Text         string        `json:"text,omitempty"`
	Modifiers    []string      `json:"modifiers,omitempty"`
	Sender       string        `json:"sender,omitempty"`
	Timestamp    string        `json:"timestamp,omitempty"`
	Clipboard    string        `json:"clipboard,omitempty"`
	FileID       string        `json:"file_id,omitempty"`
	FileName     string        `json:"file_name,omitempty"`
	FileSize     int64         `json:"file_size,omitempty"`
	FileData     string        `json:"file_data,omitempty"`
	EOF          bool          `json:"eof,omitempty"`
}

func normalizeID(id string) string {
	var sb strings.Builder
	for _, r := range id {
		if r >= '0' && r <= '9' {
			sb.WriteRune(r)
		}
	}
	return sb.String()
}

func formatID(id string) string {
	clean := normalizeID(id)
	if len(clean) == 9 {
		return fmt.Sprintf("%s %s %s", clean[0:3], clean[3:6], clean[6:9])
	}
	return clean
}

var upgrader = websocket.Upgrader{
	ReadBufferSize:  64 * 1024,
	WriteBufferSize: 256 * 1024,
	CheckOrigin: func(r *http.Request) bool {
		return true
	},
}

type hostPeer struct {
	id         string
	hostname   string
	osName     string
	passwords  []string
	monitors   []MonitorInfo
	conn       *websocket.Conn
	writeMu    sync.Mutex
	ctrlMu     sync.RWMutex
	controller *controllerPeer
}

func (h *hostPeer) sendJSON(msg Envelope) error {
	h.writeMu.Lock()
	defer h.writeMu.Unlock()
	_ = h.conn.SetWriteDeadline(time.Now().Add(8 * time.Second))
	return h.conn.WriteJSON(msg)
}

func (h *hostPeer) checkPassword(attempt string) bool {
	attempt = strings.TrimSpace(attempt)
	if attempt == "" {
		return false
	}
	for _, valid := range h.passwords {
		valid = strings.TrimSpace(valid)
		if valid != "" && subtle.ConstantTimeCompare([]byte(attempt), []byte(valid)) == 1 {
			return true
		}
	}
	return false
}

type controllerPeer struct {
	conn       *websocket.Conn
	deviceName string
	writeMu    sync.Mutex
	frameCh    chan []byte
	stopCh     chan struct{}
	closeOnce  sync.Once
	hostMu     sync.RWMutex
	target     *hostPeer
}

func newControllerPeer(conn *websocket.Conn) *controllerPeer {
	cp := &controllerPeer{
		conn:    conn,
		frameCh: make(chan []byte, 2),
		stopCh:  make(chan struct{}),
	}
	go cp.frameWriterLoop()
	return cp
}

func (c *controllerPeer) sendJSON(msg Envelope) error {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	_ = c.conn.SetWriteDeadline(time.Now().Add(8 * time.Second))
	return c.conn.WriteJSON(msg)
}

func (c *controllerPeer) enqueueFrame(frame []byte) {
	select {
	case c.frameCh <- frame:
	default:
		select {
		case <-c.frameCh:
		default:
		}
		select {
		case c.frameCh <- frame:
		default:
		}
	}
}

func (c *controllerPeer) frameWriterLoop() {
	for {
		select {
		case <-c.stopCh:
			return
		case frame := <-c.frameCh:
			c.writeMu.Lock()
			_ = c.conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
			err := c.conn.WriteMessage(websocket.BinaryMessage, frame)
			c.writeMu.Unlock()
			if err != nil {
				c.shutdown()
				return
			}
		}
	}
}

func (c *controllerPeer) shutdown() {
	c.closeOnce.Do(func() {
		close(c.stopCh)
		_ = c.conn.Close()
	})
}

type Hub struct {
	mu       sync.RWMutex
	hosts    map[string]*hostPeer
	failMu   sync.Mutex
	failHits map[string]int
}

func NewHub() *Hub {
	return &Hub{
		hosts:    make(map[string]*hostPeer),
		failHits: make(map[string]int),
	}
}

func (hub *Hub) OnlineHostCount() int {
	hub.mu.RLock()
	defer hub.mu.RUnlock()
	return len(hub.hosts)
}

func (hub *Hub) Handler(staticFS fs.FS) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"status":       "ok",
			"online_hosts": hub.OnlineHostCount(),
		})
	})
	mux.HandleFunc("/ws/host", hub.handleHostWS)
	mux.HandleFunc("/ws/controller", hub.handleControllerWS)
	mux.HandleFunc("/api/info", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		resp := map[string]any{
			"service":      "Fliqx Connect — Fliqx Smart Solution (fliqxsmartsolution.com)",
			"online_hosts": hub.OnlineHostCount(),
		}
		_ = json.NewEncoder(w).Encode(resp)
	})
	fileServer := http.FileServer(http.FS(staticFS))
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
		w.Header().Set("Pragma", "no-cache")
		w.Header().Set("Expires", "0")
		fileServer.ServeHTTP(w, r)
	})
	return mux
}

func (hub *Hub) handleHostWS(w http.ResponseWriter, r *http.Request) {
	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	conn.SetReadLimit(16 * 1024 * 1024)

	_ = conn.SetReadDeadline(time.Now().Add(10 * time.Second))
	var reg Envelope
	if err := conn.ReadJSON(&reg); err != nil || reg.Type != "register_host" {
		_ = conn.Close()
		return
	}
	_ = conn.SetReadDeadline(time.Time{})

	hostID := normalizeID(reg.HostID)
	if len(hostID) != 9 {
		_ = conn.Close()
		return
	}

	hp := &hostPeer{
		id:        hostID,
		hostname:  reg.Hostname,
		osName:    reg.OS,
		passwords: strings.Split(reg.Password, ","),
		monitors:  reg.Monitors,
		conn:      conn,
	}

	hub.mu.Lock()
	if old, ok := hub.hosts[hostID]; ok {
		_ = old.conn.Close()
	}
	hub.hosts[hostID] = hp
	hub.mu.Unlock()

	log.Printf("[Relay] Host registered: ID=%s (%s)", formatID(hostID), hp.hostname)

	defer func() {
		hub.mu.Lock()
		if cur, ok := hub.hosts[hostID]; ok && cur == hp {
			delete(hub.hosts, hostID)
		}
		hub.mu.Unlock()

		hp.ctrlMu.Lock()
		ctrl := hp.controller
		hp.controller = nil
		hp.ctrlMu.Unlock()

		if ctrl != nil {
			_ = ctrl.sendJSON(Envelope{
				Type:    "session_ended",
				Message: "Remote computer went offline.",
			})
			ctrl.shutdown()
		}
		_ = conn.Close()
		log.Printf("[Relay] Host disconnected: ID=%s", formatID(hostID))
	}()

	for {
		msgType, data, err := conn.ReadMessage()
		if err != nil {
			return
		}

		hp.ctrlMu.RLock()
		ctrl := hp.controller
		hp.ctrlMu.RUnlock()

		if msgType == websocket.BinaryMessage {
			if ctrl != nil && len(data) > 1 {
				ctrl.enqueueFrame(data)
			}
			continue
		}

		var env Envelope
		if err := json.Unmarshal(data, &env); err != nil {
			continue
		}

		switch env.Type {
		case "ping":
			_ = hp.sendJSON(Envelope{Type: "pong"})
		case "pong":
		case "update_password":
			hp.passwords = strings.Split(env.Password, ",")
		case "disconnect_controller":
			hp.ctrlMu.Lock()
			active := hp.controller
			hp.controller = nil
			hp.ctrlMu.Unlock()
			if active != nil {
				_ = active.sendJSON(Envelope{
					Type:    "session_ended",
					Message: env.Message,
				})
				active.shutdown()
			}
		default:
			if ctrl != nil {
				_ = ctrl.sendJSON(env)
			}
		}
	}
}

func (hub *Hub) handleControllerWS(w http.ResponseWriter, r *http.Request) {
	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	conn.SetReadLimit(16 * 1024 * 1024)

	ctrl := newControllerPeer(conn)
	defer func() {
		ctrl.hostMu.RLock()
		hp := ctrl.target
		ctrl.hostMu.RUnlock()

		if hp != nil {
			hp.ctrlMu.Lock()
			if hp.controller == ctrl {
				hp.controller = nil
				_ = hp.sendJSON(Envelope{Type: "session_ended"})
			}
			hp.ctrlMu.Unlock()
		}
		ctrl.shutdown()
	}()

	clientIP := r.RemoteAddr
	if hostPart, _, err := net.SplitHostPort(r.RemoteAddr); err == nil {
		clientIP = hostPart
	}

	for {
		var env Envelope
		if err := conn.ReadJSON(&env); err != nil {
			return
		}

		if env.Type == "ping" {
			_ = ctrl.sendJSON(Envelope{Type: "pong"})
			continue
		}
		if env.Type == "pong" {
			continue
		}

		if env.Type == "connect_request" {
			hub.failMu.Lock()
			fails := hub.failHits[clientIP]
			hub.failMu.Unlock()
			if fails >= 12 {
				_ = ctrl.sendJSON(Envelope{
					Type:    "auth_error",
					Message: "Too many failed attempts. Please wait and try again.",
				})
				time.Sleep(1500 * time.Millisecond)
				return
			}

			targetID := normalizeID(env.HostID)
			hub.mu.RLock()
			hp, exists := hub.hosts[targetID]
			hub.mu.RUnlock()

			if !exists {
				_ = ctrl.sendJSON(Envelope{
					Type:    "auth_error",
					Message: "Partner ID is offline or not found.",
				})
				continue
			}

			if !hp.checkPassword(env.Password) {
				hub.failMu.Lock()
				hub.failHits[clientIP]++
				hub.failMu.Unlock()
				_ = ctrl.sendJSON(Envelope{
					Type:    "auth_error",
					Message: "Incorrect password. Please check Partner password.",
				})
				continue
			}

			hub.failMu.Lock()
			delete(hub.failHits, clientIP)
			hub.failMu.Unlock()

			hp.ctrlMu.Lock()
			prev := hp.controller
			hp.controller = ctrl
			hp.ctrlMu.Unlock()
			if prev != nil && prev != ctrl {
				_ = prev.sendJSON(Envelope{
					Type:    "session_ended",
					Message: "Another support technician connected to this PC.",
				})
				prev.shutdown()
			}

			ctrl.deviceName = env.DeviceName
			ctrl.hostMu.Lock()
			ctrl.target = hp
			ctrl.hostMu.Unlock()

			_ = ctrl.sendJSON(Envelope{
				Type:     "auth_ok",
				HostID:   formatID(hp.id),
				Hostname: hp.hostname,
				OS:       hp.osName,
				Monitors: hp.monitors,
			})

			_ = hp.sendJSON(Envelope{
				Type:       "session_started",
				DeviceName: env.DeviceName,
				Quality:    env.Quality,
				MaxWidth:   env.MaxWidth,
				FPS:        env.FPS,
			})
			log.Printf("[Relay] Connected controller (%s) -> Host %s (%s)", env.DeviceName, formatID(hp.id), hp.hostname)
			continue
		}

		ctrl.hostMu.RLock()
		hp := ctrl.target
		ctrl.hostMu.RUnlock()
		if hp == nil {
			continue
		}
		_ = hp.sendJSON(env)
	}
}

func main() {
	defaultPort := 8080
	if envPort := os.Getenv("PORT"); envPort != "" {
		if p, err := strconv.Atoi(envPort); err == nil && p > 0 {
			defaultPort = p
		}
	}

	port := flag.Int("port", defaultPort, "HTTP & WebSocket listen port")
	flag.Parse()

	hub := NewHub()
	handler := hub.Handler(embeddedWebFS)

	addr := fmt.Sprintf("0.0.0.0:%d", *port)
	log.Printf("Fliqx Connect Cloud Relay listening on %s", addr)
	if err := http.ListenAndServe(addr, handler); err != nil {
		log.Fatalf("Relay server stopped: %v", err)
	}
}
