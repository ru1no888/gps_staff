/**
 * ESP32 GPS Emergency SOS Web App & Virtual Device Simulator
 * Real-time map tracking, realistic OLED emulator, satellite tiles, reverse geocoding
 */

// Global State
let map = null;
let googleRoadLayer = null;
let googleSatLayer = null;
let osmLayer = null;
let activeLayer = null;
let currentMarker = null;
let pulseCircle = null;
let ws = null;
let soundEnabled = true;
let audioCtx = null;
let sirenInterval = null;
let latestAlert = null;

// Virtual GPS Device Simulator State
const simState = {
  lat: 13.75633,
  lng: 100.50177,
  alt: 14.2,
  speed: 0.0,
  heading: 142,
  sats: 11,
  hdop: 0.8,
  fix: true,
  battery: 92,
  address: 'พระบรมมหาราชวัง เขตพระนคร กรุงเทพมหานคร',
  presetKey: 'bangkok_siam'
};

const PRESET_COORDS = {
  bangkok_siam: { lat: 13.75633, lng: 100.50177, alt: 14.2, name: 'พระบรมมหาราชวัง เขตพระนคร กรุงเทพมหานคร' },
  suvarnabhumi: { lat: 13.69000, lng: 100.75010, alt: 8.5, name: 'ท่าอากาศยานสุวรรณภูมิ อ.บางพลี จ.สมุทรปราการ' },
  chiangmai_doi: { lat: 18.58880, lng: 98.48700, alt: 2565.0, name: 'ยอดดอยอินทนนท์ อ.จอมทอง จ.เชียงใหม่' },
  phuket_promthep: { lat: 7.76380, lng: 98.30520, alt: 60.0, name: 'แหลมพรหมเทพ ต.ราไวย์ อ.เมืองภูเก็ต' },
  pattaya_balihai: { lat: 12.92470, lng: 100.86750, alt: 6.2, name: 'ท่าเรือแหลมบาลีฮาย เมืองพัทยา จ.ชลบุรี' }
};

// Satellite PRN mock data
const SAT_PRNS = [
  { prn: '03', snr: 44 },
  { prn: '08', snr: 39 },
  { prn: '14', snr: 48 },
  { prn: '19', snr: 42 },
  { prn: '22', snr: 36 },
  { prn: '28', snr: 45 },
  { prn: '31', snr: 40 },
  { prn: '32', snr: 35 }
];

// Initialize on DOM load
document.addEventListener('DOMContentLoaded', () => {
  initMap();
  initTabs();
  initWebSocket();
  initUIEventListeners();
  initVirtualGpsSimulator();
  fetchInitialAlerts();
});

// 1. Initialize Leaflet Map with Google Maps & OpenStreetMap Layers
function initMap() {
  // 1. Google Maps Road / Street Vector Layer (Free, no API key required)
  googleRoadLayer = L.tileLayer('https://mt{s}.google.com/vt/lyrs=m&x={x}&y={y}&z={z}', {
    maxZoom: 20,
    subdomains: ['0', '1', '2', '3'],
    attribution: 'Google Maps'
  });

  // 2. Google Maps Hybrid Satellite (True aerial photography with road overlays & labels)
  googleSatLayer = L.tileLayer('https://mt{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}', {
    maxZoom: 20,
    subdomains: ['0', '1', '2', '3'],
    attribution: 'Google Satellite Hybrid'
  });

  // 3. OpenStreetMap Layer (Standard Cartography)
  osmLayer = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    subdomains: ['a', 'b', 'c'],
    attribution: 'OpenStreetMap'
  });

  activeLayer = googleRoadLayer;

  map = L.map('map', {
    zoomControl: true,
    attributionControl: false,
    layers: [googleRoadLayer]
  }).setView([simState.lat, simState.lng], 14);

  // Set initial marker
  updateMapPosition(simState.lat, simState.lng, false);
  reverseGeocode(simState.lat, simState.lng);
}

// 2. Tab Navigation
function initTabs() {
  const tabs = document.querySelectorAll('.nav-tab');
  const contents = document.querySelectorAll('.tab-content');

  tabs.forEach(tab => {
    tab.addEventListener('click', () => {
      const targetId = `tab-${tab.dataset.tab}`;

      tabs.forEach(t => t.classList.remove('active'));
      contents.forEach(c => c.classList.remove('active'));

      tab.classList.add('active');
      const targetContent = document.getElementById(targetId);
      if (targetContent) {
        targetContent.classList.add('active');
      }

      // If switching back to dashboard, force map resize calculation
      if (tab.dataset.tab === 'dashboard' && map) {
        setTimeout(() => map.invalidateSize(), 200);
      }
    });
  });
}

// 3. Update Map Marker
let trackPolyline = null;
let trackHistory = [];

function updateMapPosition(lat, lng, isEmergency = true) {
  if (!map) return;

  const latlng = [lat, lng];

  if (!trackPolyline) {
    trackPolyline = L.polyline([], {
      color: '#3b82f6',
      weight: 4,
      opacity: 0.85,
      dashArray: '4, 6',
      lineCap: 'round'
    }).addTo(map);
  }
  trackPolyline.addLatLng(latlng);
  trackHistory.push(latlng);
  if (trackHistory.length > 500) trackHistory.shift();

  if (!currentMarker) {
    const customIcon = L.divIcon({
      className: 'leaflet-sos-marker',
      html: `
        <div class="sos-pulse-ring" id="markerPulseRing"></div>
        <div class="sos-marker-dot" id="markerDot"></div>
      `,
      iconSize: [20, 20],
      iconAnchor: [10, 10]
    });
    currentMarker = L.marker(latlng, { icon: customIcon }).addTo(map);
  } else {
    currentMarker.setLatLng(latlng);
  }

  const pulseRing = document.getElementById('markerPulseRing');
  const markerDot = document.getElementById('markerDot');

  if (isEmergency) {
    if (pulseCircle) map.removeLayer(pulseCircle);
    pulseCircle = L.circle(latlng, {
      color: '#ef4444',
      fillColor: '#ef4444',
      fillOpacity: 0.22,
      radius: 120
    }).addTo(map);

    if (pulseRing) pulseRing.style.borderColor = '#ef4444';
    if (markerDot) markerDot.style.backgroundColor = '#ef4444';

    currentMarker.bindPopup(`
      <div style="font-family: 'Kanit', sans-serif; text-align: center; padding: 4px;">
        <b style="color: #ef4444; font-size: 1rem;">🚨 สัญญาณฉุกเฉิน (SOS)!</b><br>
        พิกัด: <b>${lat.toFixed(6)}, ${lng.toFixed(6)}</b><br>
        <span style="font-size: 0.8rem; color: #64748b;">${simState.address || ''}</span><br>
        <a href="https://www.google.com/maps?q=${lat},${lng}" target="_blank" style="display: inline-block; margin-top: 6px; color: #2563eb; font-weight: 600;">เปิดใน Google Maps ↗</a>
      </div>
    `).openPopup();

    map.flyTo(latlng, 17, { animate: true, duration: 1.0 });
  } else {
    if (pulseRing) pulseRing.style.borderColor = '#3b82f6';
    if (markerDot) markerDot.style.backgroundColor = '#3b82f6';
    if (!map.getBounds().contains(latlng)) {
      map.panTo(latlng, { animate: true, duration: 0.6 });
    }
  }
}

// 4. Reverse Geocode (Get Real Address from Lat/Lng)
async function reverseGeocode(lat, lng) {
  const addrElem = document.getElementById('liveAddressText');
  const oledAddrElem = document.getElementById('oledAddressTag');

  if (addrElem) addrElem.innerText = `พิกัด (${lat.toFixed(5)}, ${lng.toFixed(5)}) กำลังค้นหาชื่อสถานที่...`;

  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&accept-language=th`);
    if (res.ok) {
      const data = await res.json();
      if (data && data.display_name) {
        simState.address = data.display_name;
        if (addrElem) addrElem.innerText = data.display_name;
        if (oledAddrElem) oledAddrElem.innerText = data.display_name;
        return;
      }
    }
  } catch (e) {
    // Fallback if offline or rate-limited
  }

  const fallback = `พิกัดละติจูด ${lat.toFixed(5)}, ลองจิจูด ${lng.toFixed(5)}`;
  simState.address = fallback;
  if (addrElem) addrElem.innerText = fallback;
  if (oledAddrElem) oledAddrElem.innerText = fallback;
}

// 5. Realistic Handheld GPS Device Simulator Engine
function initVirtualGpsSimulator() {
  renderSatBars();
  updateOledDisplay();

  // Preset location dropdown change
  const presetSelect = document.getElementById('presetLocationSelect');
  presetSelect.addEventListener('change', (e) => {
    const key = e.target.value;
    const customGroup = document.getElementById('customCoordGroup');

    if (key === 'custom') {
      customGroup.style.display = 'block';
    } else {
      customGroup.style.display = 'none';
      const preset = PRESET_COORDS[key];
      if (preset) {
        simState.lat = preset.lat;
        simState.lng = preset.lng;
        simState.alt = preset.alt;
        simState.address = preset.name;
        updateOledDisplay();
        updateMapPosition(preset.lat, preset.lng, false);
        reverseGeocode(preset.lat, preset.lng);
      }
    }
  });

  // Apply custom coordinates button
  document.getElementById('btnApplyCustomCoords').addEventListener('click', () => {
    const lat = parseFloat(document.getElementById('customLatInput').value);
    const lng = parseFloat(document.getElementById('customLngInput').value);
    if (!isNaN(lat) && !isNaN(lng)) {
      simState.lat = lat;
      simState.lng = lng;
      updateOledDisplay();
      updateMapPosition(lat, lng, false);
      reverseGeocode(lat, lng);
    }
  });

  // Real GPS Location from Browser
  document.getElementById('btnGetMyRealLocation').addEventListener('click', () => {
    const statusText = document.getElementById('geoPromptStatus');
    statusText.innerText = '📡 กำลังขอพิกัด GPS จากเบราว์เซอร์ของคุณ...';

    if (!('geolocation' in navigator)) {
      statusText.innerText = '❌ เบราว์เซอร์นี้ไม่รองรับ Geolocation API';
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        simState.lat = pos.coords.latitude;
        simState.lng = pos.coords.longitude;
        simState.alt = pos.coords.altitude || 12.0;
        simState.speed = pos.coords.speed ? (pos.coords.speed * 3.6).toFixed(1) : 0.0;
        simState.heading = pos.coords.heading || 0;
        simState.fix = true;

        statusText.innerHTML = `<span style="color: #34d399;">✅ ดึงพิกัดจริงสำเร็จ: ${simState.lat.toFixed(5)}, ${simState.lng.toFixed(5)}</span>`;
        updateOledDisplay();
        updateMapPosition(simState.lat, simState.lng, false);
        reverseGeocode(simState.lat, simState.lng);
      },
      (err) => {
        statusText.innerText = `⚠️ ไม่สามารถดึงพิกัดได้: ${err.message}`;
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  });

  // Speed slider
  const speedSlider = document.getElementById('simSpeedSlider');
  const speedVal = document.getElementById('simSpeedVal');
  speedSlider.addEventListener('input', (e) => {
    simState.speed = parseFloat(e.target.value);
    speedVal.innerText = `${simState.speed} กม./ชม.`;
    document.getElementById('oledSpeed').innerText = simState.speed.toFixed(1);
    document.getElementById('teleSpeed').innerText = `${simState.speed.toFixed(1)} กม./ชม.`;
  });

  // Signal quality selector
  document.getElementById('simSignalQuality').addEventListener('change', (e) => {
    const mode = e.target.value;
    if (mode === 'ideal') {
      simState.sats = 12; simState.hdop = 0.8; simState.fix = true;
    } else if (mode === 'moderate') {
      simState.sats = 6; simState.hdop = 1.8; simState.fix = true;
    } else if (mode === 'weak') {
      simState.sats = 3; simState.hdop = 4.5; simState.fix = true;
    } else if (mode === 'nofix') {
      simState.sats = 0; simState.hdop = 99.9; simState.fix = false;
    }
    updateOledDisplay();
  });

  // Big Physical Glowing Red SOS Button on Device Bezel
  const btnPhysical = document.getElementById('btnPhysicalSos');
  btnPhysical.addEventListener('click', () => {
    triggerPhysicalSosAlert();
  });

  // Micro buttons
  document.getElementById('btnDeviceMute').addEventListener('click', () => {
    document.getElementById('btnToggleSound').click();
  });

  document.getElementById('btnDeviceSendPos').addEventListener('click', () => {
    triggerPhysicalSosAlert(false);
  });

  // NMEA Terminal Toggle
  const btnToggleNmea = document.getElementById('btnToggleNmeaConsole');
  const nmeaCard = document.getElementById('nmeaTerminalCard');
  btnToggleNmea.addEventListener('click', () => {
    nmeaCard.style.display = nmeaCard.style.display === 'none' ? 'block' : 'none';
  });

  document.getElementById('btnClearNmea').addEventListener('click', () => {
    document.getElementById('nmeaTerminalBody').innerHTML = '';
  });

  // Periodic NMEA sentence generator & live clock
  setInterval(updateLiveClockAndNmea, 1000);
}

// 6. Update OLED Screen Readouts
function updateOledDisplay() {
  const oledLat = document.getElementById('oledLat');
  const oledLng = document.getElementById('oledLng');
  const oledDms = document.getElementById('oledDms');
  const oledSpeed = document.getElementById('oledSpeed');
  const oledAlt = document.getElementById('oledAlt');
  const oledHeading = document.getElementById('oledHeading');
  const oledCompassDir = document.getElementById('oledCompassDir');
  const oledHdop = document.getElementById('oledHdop');
  const oledSatText = document.getElementById('oledSatText');
  const oledSatIcon = document.getElementById('oledSatIcon');
  const devLed = document.getElementById('deviceStatusLed');

  const lat = simState.lat;
  const lng = simState.lng;

  oledLat.innerText = `${Math.abs(lat).toFixed(6)}° ${lat >= 0 ? 'N' : 'S'}`;
  oledLng.innerText = `${Math.abs(lng).toFixed(6)}° ${lng >= 0 ? 'E' : 'W'}`;
  oledDms.innerText = toDMS(lat, lng);
  oledSpeed.innerText = simState.speed.toFixed(1);
  oledAlt.innerText = simState.alt.toFixed(1);
  oledHeading.innerText = `${Math.floor(simState.heading)}°`;
  oledCompassDir.innerText = getCompassDirection(simState.heading);
  oledHdop.innerText = simState.hdop.toFixed(1);

  if (simState.fix) {
    oledSatText.innerText = `SATS: ${simState.sats} (3D FIX)`;
    oledSatIcon.style.color = '#ffd000';
    devLed.style.background = '#10b981';
    devLed.style.boxShadow = '0 0 10px #10b981';
  } else {
    oledSatText.innerText = `SATS: 0 (NO FIX)`;
    oledSatIcon.style.color = '#ef4444';
    devLed.style.background = '#ef4444';
    devLed.style.boxShadow = '0 0 10px #ef4444';
  }

  // Update telemetry bar on main tab as well
  document.getElementById('teleCoords').innerText = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
  document.getElementById('teleSats').innerText = `${simState.sats} ดวง`;
  document.getElementById('teleHdop').innerText = simState.hdop.toFixed(1);
  document.getElementById('teleBattery').innerText = `${simState.battery} %`;
}

// 7. Render Satellite SNR Bars
function renderSatBars() {
  const container = document.getElementById('oledSatBars');
  container.innerHTML = '';

  SAT_PRNS.forEach(sat => {
    const wrapper = document.createElement('div');
    wrapper.className = 'sat-bar-wrapper';

    const barHeightPercent = Math.min(100, Math.max(15, (sat.snr / 50) * 100));
    wrapper.innerHTML = `
      <div class="sat-bar" style="height: ${barHeightPercent}%;"></div>
      <span class="sat-prn">${sat.prn}</span>
    `;
    container.appendChild(wrapper);
  });
}

// Helper: Convert DD to DMS (Degrees, Minutes, Seconds)
function toDMS(lat, lng) {
  function convert(val) {
    const abs = Math.abs(val);
    const deg = Math.floor(abs);
    const minFloat = (abs - deg) * 60;
    const min = Math.floor(minFloat);
    const sec = ((minFloat - min) * 60).toFixed(1);
    return `${deg}°${min}'${sec}"`;
  }
  return `${convert(lat)}${lat >= 0 ? 'N' : 'S'} ${convert(lng)}${lng >= 0 ? 'E' : 'W'}`;
}

// Helper: Cardinal direction
function getCompassDirection(deg) {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const index = Math.round(((deg %= 360) < 0 ? deg + 360 : deg) / 45) % 8;
  return dirs[index];
}

// 8. Trigger Alert from Physical Handheld SOS Button
async function triggerPhysicalSosAlert(isEmergency = true) {
  playChirpSound();

  const oledAlert = document.getElementById('oledAlertState');
  oledAlert.style.display = 'flex';
  oledAlert.innerHTML = `<i class="fa-solid fa-triangle-exclamation"></i> <span>🚨 ${isEmergency ? 'SOS EMERGENCY TRANSMITTING...' : 'SENDING TELEMETRY PACKET...'}</span>`;

  setTimeout(() => {
    oledAlert.style.display = 'none';
  }, 4000);

  const payload = {
    device_id: 'ESP32-TACTICAL-01',
    alert_type: isEmergency ? 'SOS_BUTTON' : 'TELEMETRY_SYNC',
    latitude: parseFloat(simState.lat.toFixed(6)),
    longitude: parseFloat(simState.lng.toFixed(6)),
    altitude: simState.alt,
    speed_kmh: simState.speed,
    satellites: simState.sats,
    hdop: simState.hdop,
    gps_fix: simState.fix,
    battery_level: simState.battery,
    notes: simState.address
  };

  try {
    const res = await fetch('/api/alert', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const json = await res.json();
    if (json.success) {
      console.log('Dispatched alert:', json.alert_id);
    }
  } catch (err) {
    console.error('Dispatch error:', err);
  }
}

// Audio Chirp for button feedback
function playChirpSound() {
  if (!soundEnabled) return;
  try {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!audioCtx) audioCtx = new AudioContext();
    if (audioCtx.state === 'suspended') audioCtx.resume();

    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(1500, audioCtx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(3000, audioCtx.currentTime + 0.12);

    gain.gain.setValueAtTime(0.3, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + 0.12);

    osc.connect(gain);
    gain.connect(audioCtx.destination);

    osc.start();
    osc.stop(audioCtx.currentTime + 0.12);
  } catch (e) {}
}

// 9. NMEA Sentence Stream Generator & UTC Clock
function updateLiveClockAndNmea() {
  const now = new Date();
  const utcStr = now.toISOString().substring(11, 19) + ' UTC';
  const oledTime = document.getElementById('oledTimeText');
  if (oledTime) oledTime.innerText = utcStr;

  const terminal = document.getElementById('nmeaTerminalBody');
  if (terminal && terminal.parentElement.style.display !== 'none') {
    const hhmmss = now.toISOString().substring(11, 19).replace(/:/g, '') + '.00';
    const latNmea = toNmeaCoord(simState.lat, true);
    const lngNmea = toNmeaCoord(simState.lng, false);
    const speedKnots = (simState.speed * 0.539957).toFixed(1);
    const dateStr = `${String(now.getDate()).padStart(2, '0')}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getFullYear()).substring(2)}`;

    const rmcRaw = `GPRMC,${hhmmss},A,${latNmea},${lngNmea},${speedKnots},${simState.heading}.0,${dateStr},,,A`;
    const rmc = `$${rmcRaw}*${calculateNmeaChecksum(rmcRaw)}`;

    const ggaRaw = `GPGGA,${hhmmss},${latNmea},${lngNmea},1,${simState.sats},${simState.hdop},${simState.alt},M,-28.0,M,,`;
    const gga = `$${ggaRaw}*${calculateNmeaChecksum(ggaRaw)}`;

    const lineRmc = document.createElement('div');
    lineRmc.className = 'nmea-line';
    lineRmc.innerText = rmc;
    terminal.appendChild(lineRmc);

    const lineGga = document.createElement('div');
    lineGga.className = 'nmea-line';
    lineGga.innerText = gga;
    terminal.appendChild(lineGga);

    // Keep last 30 lines
    while (terminal.children.length > 30) {
      terminal.removeChild(terminal.firstChild);
    }
    terminal.scrollTop = terminal.scrollHeight;
  }
}

function toNmeaCoord(val, isLat) {
  const abs = Math.abs(val);
  const deg = Math.floor(abs);
  const min = ((abs - deg) * 60).toFixed(4);
  const padDeg = isLat ? String(deg).padStart(2, '0') : String(deg).padStart(3, '0');
  const dir = isLat ? (val >= 0 ? 'N' : 'S') : (val >= 0 ? 'E' : 'W');
  return `${padDeg}${min},${dir}`;
}

function calculateNmeaChecksum(sentence) {
  let checksum = 0;
  for (let i = 0; i < sentence.length; i++) {
    checksum ^= sentence.charCodeAt(i);
  }
  return checksum.toString(16).toUpperCase().padStart(2, '0');
}

// 10. Web Audio Siren
function playEmergencySiren() {
  if (!soundEnabled) return;

  try {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!audioCtx) audioCtx = new AudioContext();
    if (audioCtx.state === 'suspended') audioCtx.resume();

    let toggle = false;
    let count = 0;
    if (sirenInterval) clearInterval(sirenInterval);

    sirenInterval = setInterval(() => {
      count++;
      if (count > 6) {
        clearInterval(sirenInterval);
        return;
      }

      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();

      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(toggle ? 880 : 620, audioCtx.currentTime);
      gain.gain.setValueAtTime(0.18, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + 0.35);

      osc.connect(gain);
      gain.connect(audioCtx.destination);

      osc.start();
      osc.stop(audioCtx.currentTime + 0.35);
      toggle = !toggle;
    }, 400);

  } catch (err) {
    console.warn('Web Audio error:', err);
  }
}

// 11. WebSocket Connection
function initWebSocket() {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${protocol}//${window.location.host}/ws`;

  const statusBadge = document.getElementById('wsStatus');
  const statusText = document.getElementById('wsStatusText');

  ws = new WebSocket(wsUrl);

  ws.onopen = () => {
    statusBadge.className = 'badge connection-badge connected';
    statusText.innerText = 'เชื่อมต่อระบบเรียลไทม์แล้ว';
  };

  ws.onclose = () => {
    statusBadge.className = 'badge connection-badge disconnected';
    statusText.innerText = 'ขาดการเชื่อมต่อ (กำลังลองใหม่...)';
    setTimeout(initWebSocket, 3000);
  };

  ws.onerror = () => {
    statusBadge.className = 'badge connection-badge disconnected';
    statusText.innerText = 'เกิดข้อผิดพลาดในการเชื่อมต่อ';
  };

  ws.onmessage = (event) => {
    try {
      const data = JSON.parse(event.data);
      handleSocketMessage(data);
    } catch (e) {
      console.error('Socket parse error:', e);
    }
  };
}

function handleSocketMessage(data) {
  if (data.type === 'NEW_ALERT') {
    handleNewAlert(data.alert);
  } else if (data.type === 'ALERT_UPDATED') {
    updateAlertItemInList(data.alert);
    if (latestAlert && latestAlert.id === data.alert.id) {
      latestAlert = data.alert;
      if (data.alert.status === 'RESOLVED') {
        document.getElementById('emergencyBanner').style.display = 'none';
      }
    }
    updateCounts();
  } else if (data.type === 'INIT_STATE') {
    renderAlertsList(data.alerts);
    if (data.alerts && data.alerts.length > 0) {
      displayAlert(data.alerts[0], false);
    }
    updateCounts();
  } else if (data.type === 'SYSTEM_RESET') {
    fetchInitialAlerts();
  }
}

function handleNewAlert(alert) {
  latestAlert = alert;
  const isEmergency = (alert.alert_type === 'SOS_BUTTON');

  // Update Live Stream Status Indicator Bar
  const streamStatus = document.getElementById('liveStreamStatus');
  const packetIdElem = document.getElementById('livePacketId');
  const packetTimeElem = document.getElementById('livePacketTime');
  const pulseDot = document.getElementById('livePulseDot');

  if (streamStatus) {
    const timeNow = new Date(alert.received_at).toLocaleTimeString('th-TH');
    if (packetIdElem) packetIdElem.innerText = `#${alert.id}`;
    if (packetTimeElem) packetTimeElem.innerText = timeNow;

    if (isEmergency) {
      streamStatus.innerHTML = `🚨 <b style="color:#ef4444;">[SOS EMERGENCY] ได้รับสัญญาณขอความช่วยเหลือฉุกเฉินจาก ${alert.device_id}!</b>`;
      if (pulseDot) { pulseDot.style.background = '#ef4444'; pulseDot.style.boxShadow = '0 0 15px #ef4444'; }
    } else {
      const fixText = alert.gps_fix ? `✅ ล็อคดาวเทียมจริง (${alert.satellites} ดวง)` : `📡 กำลังค้นหาดาวเทียม (Sats: ${alert.satellites})`;
      streamStatus.innerHTML = `🛰️ <b style="color:#38bdf8;">รับพิกัดสดจาก ESP32:</b> ${alert.latitude.toFixed(5)}, ${alert.longitude.toFixed(5)} | ${fixText} | ความเร็ว: ${alert.speed_kmh} กม./ชม.`;
      if (pulseDot) {
        pulseDot.style.background = '#38bdf8';
        pulseDot.style.boxShadow = '0 0 15px #38bdf8';
        setTimeout(() => { pulseDot.style.background = '#10b981'; pulseDot.style.boxShadow = '0 0 10px #10b981'; }, 300);
      }
    }
  }

  if (isEmergency) {
    playEmergencySiren();
    showBrowserNotification(alert);
    showEmergencyBanner(alert);
    prependAlertToList(alert);
    updateCounts();
  }

  updateMapPosition(alert.latitude, alert.longitude, isEmergency);

  // Sync to Virtual GPS / Telemetry state
  simState.lat = alert.latitude;
  simState.lng = alert.longitude;
  simState.sats = alert.satellites;
  simState.speed = alert.speed_kmh;
  simState.hdop = alert.hdop;
  simState.alt = alert.altitude;
  simState.fix = alert.gps_fix;
  updateOledDisplay();

  // Reverse geocode at most once every 15s to avoid rate limits
  if (isEmergency || !simState.lastGeocode || (Date.now() - simState.lastGeocode > 15000)) {
    simState.lastGeocode = Date.now();
    reverseGeocode(alert.latitude, alert.longitude);
  }
}

function showEmergencyBanner(alert) {
  const banner = document.getElementById('emergencyBanner');
  const title = document.getElementById('bannerTitle');
  const sub = document.getElementById('bannerSubtitle');
  const gmapsLink = document.getElementById('bannerGmapsLink');

  title.innerText = `🚨 ตรวจพบสัญญาณขอความช่วยเหลือฉุกเฉิน (SOS) - ${alert.device_id}!`;
  sub.innerText = `พิกัด: ${alert.latitude.toFixed(6)}, ${alert.longitude.toFixed(6)} | เวลา: ${new Date(alert.received_at).toLocaleTimeString('th-TH')} | ดาวเทียม: ${alert.satellites} ดวง`;
  gmapsLink.href = alert.google_maps_url;
  banner.style.display = 'flex';
}

function showBrowserNotification(alert) {
  if (!('Notification' in window)) return;
  if (Notification.permission === 'granted') {
    const notify = new Notification(`🚨 SOS ฉุกเฉิน: ${alert.device_id}`, {
      body: `พิกัด: ${alert.latitude.toFixed(6)}, ${alert.longitude.toFixed(6)} | ดาวเทียม: ${alert.satellites} ดวง`,
      icon: '/assets/esp32_gps_tracker.jpg'
    });
    notify.onclick = () => {
      window.focus();
      window.open(alert.google_maps_url, '_blank');
    };
  }
}

// 12. Render Alerts List
function renderAlertsList(alerts) {
  const container = document.getElementById('alertsList');
  if (!alerts || alerts.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <i class="fa-solid fa-shield-halved"></i>
        <p>ยังไม่มีรายการแจ้งเตือนฉุกเฉิน ระบบพร้อมรับสัญญาณตลอด 24 ชม.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = '';
  alerts.forEach(alert => {
    container.appendChild(createAlertElement(alert));
  });
}

function prependAlertToList(alert) {
  const container = document.getElementById('alertsList');
  const empty = container.querySelector('.empty-state');
  if (empty) empty.remove();
  const el = createAlertElement(alert);
  container.prepend(el);
}

function createAlertElement(alert) {
  const item = document.createElement('div');
  const isActive = alert.status === 'ACTIVE';
  item.className = `alert-item ${isActive ? 'active' : 'resolved'}`;
  item.id = `alert-item-${alert.id}`;

  const timeStr = new Date(alert.received_at).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  item.innerHTML = `
    <div class="alert-item-header">
      <div class="alert-item-device">
        <i class="fa-solid ${isActive ? 'fa-triangle-exclamation text-danger' : 'fa-circle-check text-success'}"></i>
        <span>${alert.device_id}</span>
      </div>
      <span class="alert-item-time">${timeStr}</span>
    </div>
    <div class="alert-item-details">
      <div>พิกัด: <b>${alert.latitude.toFixed(6)}, ${alert.longitude.toFixed(6)}</b></div>
      <div>ดาวเทียม: ${alert.satellites} ดวง | ความเร็ว: ${alert.speed_kmh} กม./ชม. | แบต: ${alert.battery_level}%</div>
      ${alert.notes ? `<div style="font-size: 0.76rem; color: #cbd5e1;">📍 ${alert.notes}</div>` : ''}
    </div>
    <div class="alert-item-actions">
      <button class="btn btn-sm btn-outline btn-view-map" data-lat="${alert.latitude}" data-lng="${alert.longitude}">
        <i class="fa-solid fa-location-crosshairs"></i> ดูในแผนที่
      </button>
      <a href="${alert.google_maps_url}" target="_blank" class="btn btn-sm btn-outline">
        <i class="fa-solid fa-arrow-up-right-from-square"></i> Maps
      </a>
      ${isActive ? `
        <button class="btn btn-sm btn-secondary btn-resolve-alert" data-id="${alert.id}">
          <i class="fa-solid fa-check"></i> จัดการแล้ว
        </button>
      ` : `<span class="badge" style="font-size: 0.75rem; color: #34d399;">จัดการแล้ว</span>`}
    </div>
  `;

  item.querySelector('.btn-view-map').addEventListener('click', () => {
    displayAlert(alert, true);
  });

  const resolveBtn = item.querySelector('.btn-resolve-alert');
  if (resolveBtn) {
    resolveBtn.addEventListener('click', () => resolveAlert(alert.id));
  }

  return item;
}

function updateAlertItemInList(updated) {
  const el = document.getElementById(`alert-item-${updated.id}`);
  if (el) el.replaceWith(createAlertElement(updated));
}

function displayAlert(alert, panMap = true) {
  latestAlert = alert;
  simState.lat = alert.latitude;
  simState.lng = alert.longitude;
  updateOledDisplay();
  reverseGeocode(alert.latitude, alert.longitude);
  if (panMap) {
    updateMapPosition(alert.latitude, alert.longitude, alert.status === 'ACTIVE');
  }
}

async function resolveAlert(id) {
  try {
    const res = await fetch(`/api/alerts/${id}/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'RESOLVED' })
    });
    const json = await res.json();
    if (json.success) console.log('Resolved alert:', id);
  } catch (err) {
    console.error('Failed to resolve alert:', err);
  }
}

async function updateCounts() {
  try {
    const res = await fetch('/api/alerts');
    const json = await res.json();
    if (json.success) {
      const activeCount = json.alerts.filter(a => a.status === 'ACTIVE').length;
      document.getElementById('countActive').innerText = activeCount;
      document.getElementById('countTotal').innerText = json.total;
    }
  } catch (err) {
    console.error('Update counts error:', err);
  }
}

async function fetchInitialAlerts() {
  try {
    const res = await fetch('/api/alerts');
    const json = await res.json();
    if (json.success) {
      renderAlertsList(json.alerts);
      updateCounts();
      if (json.alerts.length > 0) {
        displayAlert(json.alerts[0], false);
      }
    }
  } catch (err) {
    console.error('Fetch alerts error:', err);
  }
}

// 13. UI Event Listeners
function initUIEventListeners() {
  // Map Layer Switcher
  const btnGoogleStreet = document.getElementById('btnLayerGoogleStreet');
  const btnGoogleSat = document.getElementById('btnLayerGoogleSat');
  const btnOSM = document.getElementById('btnLayerOSM');

  function switchMapLayer(targetLayer, activeBtn) {
    if (activeLayer === targetLayer) return;
    [btnGoogleStreet, btnGoogleSat, btnOSM].forEach(b => {
      if (b) b.classList.remove('active');
    });
    if (activeBtn) activeBtn.classList.add('active');
    if (activeLayer) map.removeLayer(activeLayer);
    map.addLayer(targetLayer);
    activeLayer = targetLayer;
  }

  if (btnGoogleStreet) btnGoogleStreet.addEventListener('click', () => switchMapLayer(googleRoadLayer, btnGoogleStreet));
  if (btnGoogleSat) btnGoogleSat.addEventListener('click', () => switchMapLayer(googleSatLayer, btnGoogleSat));
  if (btnOSM) btnOSM.addEventListener('click', () => switchMapLayer(osmLayer, btnOSM));

  // Sound Toggle
  const btnAudio = document.getElementById('btnToggleSound');
  btnAudio.addEventListener('click', () => {
    soundEnabled = !soundEnabled;
    btnAudio.innerHTML = soundEnabled 
      ? '<i class="fa-solid fa-volume-high"></i><span>เสียงเตือน: เปิด</span>'
      : '<i class="fa-solid fa-volume-xmark"></i><span>เสียงเตือน: ปิด</span>';
  });

  // Browser Notification Request
  const btnNotify = document.getElementById('btnRequestNotify');
  btnNotify.addEventListener('click', async () => {
    if ('Notification' in window) {
      const perm = await Notification.requestPermission();
      if (perm === 'granted') {
        alert('เปิดการแจ้งเตือนบนเบราว์เซอร์สำเร็จ!');
      } else {
        alert('เบราว์เซอร์ไม่อนุญาตให้แจ้งเตือน');
      }
    }
  });

  // Recenter Map
  document.getElementById('btnRecenter').addEventListener('click', () => {
    if (latestAlert) {
      map.flyTo([latestAlert.latitude, latestAlert.longitude], 16);
    } else {
      map.flyTo([simState.lat, simState.lng], 16);
    }
  });

  // Acknowledge Banner Button
  document.getElementById('btnAcknowledge').addEventListener('click', () => {
    if (latestAlert && latestAlert.status === 'ACTIVE') {
      resolveAlert(latestAlert.id);
    }
    document.getElementById('emergencyBanner').style.display = 'none';
  });

  // Clear History
  document.getElementById('btnClearHistory').addEventListener('click', async () => {
    if (confirm('ต้องการล้างประวัติการแจ้งเตือนทั้งหมดหรือไม่?')) {
      await fetch('/api/reset', { method: 'POST' });
      document.getElementById('emergencyBanner').style.display = 'none';
      fetchInitialAlerts();
    }
  });

  // Quick SOS Simulation Button on Sidebar
  document.getElementById('btnSimulateSOS').addEventListener('click', () => {
    triggerPhysicalSosAlert(true);
  });
}
