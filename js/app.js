import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { STLExporter } from 'three/addons/exporters/STLExporter.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { Brush, Evaluator, ADDITION, SUBTRACTION, INTERSECTION } from 'three-bvh-csg';

/* ============================================================
   NARZĘDZIA POMOCNICZE
   ============================================================ */
const $ = (id) => document.getElementById(id);
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
const num = (v, fallback = 1) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
};
const fmt = (v, d = 1) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return '0';
    return String(parseFloat(n.toFixed(d)));
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));
const triCount = (g) => {
    if (!g) return 0;
    if (g.index) return Math.floor(g.index.count / 3);
    return g.attributes && g.attributes.position ? Math.floor(g.attributes.position.count / 3) : 0;
};
const formatVolume = (v) => {
    if (v == null || !Number.isFinite(v)) return '—';
    if (v >= 1000) return (v / 1000).toFixed(2) + ' cm³';
    return v.toFixed(1) + ' mm³';
};
const formatInt = (n) => Math.round(n).toLocaleString('pl-PL');
const deg = (rad) => THREE.MathUtils.radToDeg(rad);
const rad = (d) => THREE.MathUtils.degToRad(d);
const ICON_EYE = '<svg viewBox="0 0 24 24"><path d="M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12s-3.5 6.5-9.5 6.5S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.7"/></svg>';
const ICON_EYE_OFF = '<svg viewBox="0 0 24 24"><path d="M3 3l18 18"/><path d="M10.6 5.7A9.8 9.8 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-3 3.9M6.2 7.1A17 17 0 0 0 2.5 12s3.5 6.5 9.5 6.5c1.3 0 2.5-.3 3.5-.8"/></svg>';
const ICON_TRASH = '<svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/></svg>';

/* ------------------------------------------------------------
   WYRAŻENIA PARAMETRÓW BRYŁ WŁASNYCH
   ------------------------------------------------------------ */
const MATH_CONSTANTS = { pi: Math.PI, e: Math.E };
const MATH_FUNCTIONS = {
    abs: Math.abs,
    sqrt: Math.sqrt,
    cbrt: Math.cbrt,
    sin: Math.sin,
    cos: Math.cos,
    tan: Math.tan,
    asin: Math.asin,
    acos: Math.acos,
    atan: Math.atan,
    atan2: Math.atan2,
    floor: Math.floor,
    ceil: Math.ceil,
    round: Math.round,
    min: Math.min,
    max: Math.max,
    pow: Math.pow,
    clamp: (v, lo, hi) => Math.min(hi, Math.max(lo, v))
};
const RECIPE_TEXT_KEYS = new Set(['shape', 'plane', 'axis', 'type', 'operation', 'op', 'name', 'label', 'unit', 'color']);
const RECIPE_RESERVED_KEYS = new Set([
    'type', 'operation', 'op', 'a', 'b', 'children', 'params',
    'position', 'translate', 'offset', 'rotation', 'rotate', 'scale'
]);

// Bezpieczne (bez eval/Function) obliczanie prostych wyrażeń, np. "w / 2 + 3".
function evalMathExpression(source, vars = {}) {
    const text = String(source ?? '').trim();
    if (!text) return 0;
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) return Number(text);

    const tokens = [];
    const re = /\s*(\d*\.?\d+(?:[eE][+-]?\d+)?|[A-Za-z_][A-Za-z0-9_]*|\*\*|[-+*/%^(),])/g;
    let last = 0;
    let match;
    while ((match = re.exec(text))) {
        const gap = text.slice(last, match.index);
        if (gap.trim()) throw new Error('Nieprawidłowy znak w wyrażeniu: ' + gap.trim());
        tokens.push(match[1]);
        last = re.lastIndex;
    }
    const tail = text.slice(last);
    if (tail.trim()) throw new Error('Nieprawidłowy znak w wyrażeniu: ' + tail.trim());
    if (!tokens.length) return 0;

    let pos = 0;
    const peek = () => tokens[pos];
    const next = () => tokens[pos++];
    const expect = (token) => {
        if (next() !== token) throw new Error('Brak znaku „' + token + '” w wyrażeniu');
    };
    const isNumber = (t) => /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(t);
    const isName = (t) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(t);

    function parseExpression() {
        let value = parseTerm();
        while (peek() === '+' || peek() === '-') {
            const op = next();
            const rhs = parseTerm();
            value = op === '+' ? value + rhs : value - rhs;
        }
        return value;
    }

    function parseTerm() {
        let value = parseUnary();
        while (peek() === '*' || peek() === '/' || peek() === '%') {
            const op = next();
            const rhs = parseUnary();
            if (op === '*') value *= rhs;
            else if (op === '/') value /= rhs;
            else value %= rhs;
        }
        return value;
    }

    function parseUnary() {
        if (peek() === '+') { next(); return parseUnary(); }
        if (peek() === '-') { next(); return -parseUnary(); }
        return parsePower();
    }

    function parsePower() {
        let value = parsePrimary();
        while (peek() === '^' || peek() === '**') {
            next();
            value = Math.pow(value, parseUnary());
        }
        return value;
    }

    function parsePrimary() {
        const token = next();
        if (token == null) throw new Error('Nieoczekiwany koniec wyrażenia');
        if (isNumber(token)) return Number(token);
        if (token === '(') {
            const value = parseExpression();
            expect(')');
            return value;
        }
        if (isName(token)) {
            if (peek() === '(') {
                next();
                const args = [];
                if (peek() !== ')') {
                    args.push(parseExpression());
                    while (peek() === ',') {
                        next();
                        args.push(parseExpression());
                    }
                }
                expect(')');
                const fn = MATH_FUNCTIONS[token];
                if (typeof fn !== 'function') throw new Error('Nieznana funkcja: ' + token);
                return fn(...args);
            }
            if (Object.prototype.hasOwnProperty.call(vars, token)) return num(vars[token], 0);
            if (Object.prototype.hasOwnProperty.call(MATH_CONSTANTS, token)) return MATH_CONSTANTS[token];
            throw new Error('Nieznany parametr: ' + token);
        }
        throw new Error('Nieoczekiwany token: ' + token);
    }

    const result = parseExpression();
    if (pos !== tokens.length) throw new Error('Nieoczekiwany token: ' + tokens[pos]);
    if (!Number.isFinite(result)) throw new Error('Wyrażenie nie zwraca liczby');
    return result;
}

function resolveRecipeValue(value, vars) {
    if (typeof value === 'number') return value;
    if (typeof value === 'string') return evalMathExpression(value, vars);
    if (Array.isArray(value)) return value.map((v) => resolveRecipeValue(v, vars));
    if (value && typeof value === 'object') {
        const out = {};
        Object.keys(value).forEach((key) => {
            out[key] = resolveRecipeValue(value[key], vars);
        });
        return out;
    }
    return value;
}

const KIND_LABELS = {
    box: 'Prostopadłościan',
    cylinder: 'Walec',
    sphere: 'Kula',
    cone: 'Stożek',
    torus: 'Torus',
    washer: 'Pierścień',
    pyramid: 'Piramida',
    extrude: 'Wyciągnięcie 2D',
    poly: 'Profil 2D',
    revolve: 'Bryła obrotowa',
    csg: 'Boolean',
    solid: 'Bryła własna',
    import: 'Model STL',
    custom: 'Obiekt'
};

const KIND_COLORS = {
    box: '#6f9dc4', cylinder: '#7aa7c9', sphere: '#719bb8', cone: '#82a7bd',
    torus: '#6e9fc0', washer: '#7d9eb8', pyramid: '#86a6bc',
    extrude: '#c9965a', poly: '#c9965a', revolve: '#c9965a', csg: '#9a8ab8',
    solid: '#8fb8c8', import: '#8fa4b8', custom: '#7d8b99'
};

const VIEWS = {
    persp:  { label: 'Perspektywa', ortho: false, dir: [0.62, -0.74, 0.54], up: [0, 0, 1],  target: [0, 0, 15], plane: 'xy' },
    top:    { label: 'Góra',        ortho: true,  dir: [0, 0, 1],          up: [0, 1, 0],  target: [0, 0, 0],  plane: 'xy' },
    bottom: { label: 'Dół',         ortho: true,  dir: [0, 0, -1],         up: [0, -1, 0], target: [0, 0, 0],  plane: 'xy' },
    front:  { label: 'Przód',       ortho: true,  dir: [0, -1, 0],         up: [0, 0, 1],  target: [0, 0, 15], plane: 'xz' },
    back:   { label: 'Tył',         ortho: true,  dir: [0, 1, 0],          up: [0, 0, 1],  target: [0, 0, 15], plane: 'xz' },
    left:   { label: 'Lewa',        ortho: true,  dir: [-1, 0, 0],         up: [0, 0, 1],  target: [0, 0, 15], plane: 'yz' },
    right:  { label: 'Prawa',       ortho: true,  dir: [1, 0, 0],          up: [0, 0, 1],  target: [0, 0, 15], plane: 'yz' }
};

const ORTHO_HEIGHT = 300;
const MAX_EDGE_TRIANGLES = 45000;
const MAX_VOLUME_TRIANGLES = 300000;
const MAX_ANALYSIS_TRIANGLES = 120000;
const MAX_EDIT_POINTS = 500;

/* ============================================================
   APLIKACJA
   ============================================================ */
class BaroqueApp {
    constructor() {
        this.objects = [];
        this.selected = null;
        this.selectedObjects = [];
        this.tool = 'select';
        this.shading = 'edges';
        this.snapEnabled = true;
        this.snapSize = 1;
        this.view = 'persp';
        this.counter = 1;
        this.history = [];
        this.historyIndex = -1;
        this.restoring = false;
        this.statVolume = null;
        this.statTriangles = 0;
        this.pointerStart = null;
        this.startedOnGizmo = false;
        this.transformChanged = false;
        this.bed = { w: 220, d: 220, h: 250, visible: false };
        this.bedGroup = null;
        this.gridGroup = null;
        this.eclipse = false;
        this.vertexEditEnabled = false;
        this.vertexHandles = null;
        this._vertexGroups = [];
        this._vertexDrag = null;
        this._vertexSelected = -1;
        this._vertexSelectedPos = null;
        this._vertexAnchor = null;
        this._vertexGizmoDrag = null;
        this._vertexCountCache = new WeakMap();
        this.profileDraft = { points: [], closed: false, selected: -1, plane: 'xy' };
        this.profileDrawMode = false;
        this.revolveAxis = 'x';
        this._profileDrag = null;
        this._profileHover = null;
        this._profileInit = false;
        this._lastProfileClick = null;
        this._profilePreview = null;
        this._profileLine = null;
        this._profileHandles = null;
        this._profileSelected = null;
        this._profileHoverLine = null;
        this._profileAxisLine = null;
        this.activeTab = 'create';
        this.customSolids = [];
        this._selectedSolidId = null;
        this._selectedPrimType = null;
        this._solidsLoaded = false;
        this.rulerPoints = [null, null];
        this._rulerDrag = null;
        this._rulerHover = null;
        this._rulerClick = null;
        this.rulerGroup = null;
        this.rulerLine = null;
        this.rulerMarkers = [];
        this.rulerPreviewGroup = null;
        this._rulerPreviewLine = null;
        this._rulerPreviewMarker = null;
        this._frameRequested = false;
        this._axisCamKey = '';
        this.backdrop = {
            plane: 'xy', width: 120, height: 90, aspect: 4 / 3,
            offsetX: 0, offsetY: 0, opacity: 65, visible: true, lockAspect: true,
            image: null, src: null, texture: null, mesh: null, fileName: '',
            pixels: null
        };
        this._backdropDraft = null;

        this.initScene();
        this.initUI();
        this.initRuler();
        this.invalidate();

        // Scena startowa jest pusta — żadna bryła ani plik STL nie są wczytywane
        // automatycznie. Użytkownik sam dodaje obiekty z panelu lub przez import.
        this.loadCustomSolids().finally(() => {
            this.resetHistory();
            this.refreshAll();
            requestAnimationFrame(() => {
                const boot = $('boot');
                if (boot) boot.classList.add('hidden');
            });
        });

        // Wczytaj w tle silnik geometrii boole'owskich (Manifold, WASM).
        setTimeout(() => { this.ensureManifoldEngine(); }, 1200);
    }

    /* ------------------------------------------------------------
       SCENA, ŚWIATŁO, KAMERY
       ------------------------------------------------------------ */
    initScene() {
        this.container = $('viewport-container');
        this.scene = new THREE.Scene();

        this.perspCamera = new THREE.PerspectiveCamera(45, 1, 0.5, 9000);
        this.perspCamera.up.set(0, 0, 1);
        this.perspCamera.position.set(190, -230, 175);

        this.orthoCamera = new THREE.OrthographicCamera(-150, 150, 150, -150, 0.5, 9000);
        this.orthoCamera.up.set(0, 0, 1);
        this.orthoCamera.position.set(0, 0, 500);

        this.activeCamera = this.perspCamera;

        this.renderer = new THREE.WebGLRenderer({
            antialias: true,
            alpha: true,
            powerPreference: 'high-performance'
        });
        this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        this.renderer.outputColorSpace = THREE.SRGBColorSpace;
        this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
        this.renderer.toneMappingExposure = 1.12;
        this.renderer.domElement.id = 'viewport-canvas';
        this.renderer.domElement.tabIndex = 0;
        this.container.insertBefore(this.renderer.domElement, this.container.firstChild);

        const hemi = new THREE.HemisphereLight(0xdbe8ff, 0x2a3036, 1.25);
        this.scene.add(hemi);

        const key = new THREE.DirectionalLight(0xffffff, 2.35);
        key.position.set(130, -170, 230);
        this.scene.add(key);

        const fill = new THREE.DirectionalLight(0x9ec6ff, 0.58);
        fill.position.set(-170, 120, 90);
        this.scene.add(fill);

        const rim = new THREE.DirectionalLight(0xffd6a0, 0.36);
        rim.position.set(90, 170, -70);
        this.scene.add(rim);

        this.createGrid();
        this.buildBed();
        this.initBackdrop();

        this.orbit = new OrbitControls(this.activeCamera, this.renderer.domElement);
        this.configureOrbit();
        this.orbit.target.set(0, 0, 15);
        // Renderowanie na żądanie: każdy ruch kamery (także wygaszanie tłumienia) zgłasza zmianę.
        this.orbit.addEventListener('change', () => this.invalidate());

        this.transform = new TransformControls(this.activeCamera, this.renderer.domElement);
        this.transform.setMode('translate');
        this.transform.setSize(0.86);
        this.transform.setSpace('world');
        this.transform.setRotationSnap(rad(15));
        this.transform.setTranslationSnap(1);
        this.transform.setScaleSnap(0.05);
        this.scene.add(this.transform);

        this.transform.addEventListener('change', () => this.invalidate());
        this.transform.addEventListener('dragging-changed', (e) => {
            this.orbit.enabled = !e.value;
            if (e.value) {
                this.transformChanged = false;
                this.startedOnGizmo = true;
            }
            this.invalidate();
        });
        this.transform.addEventListener('objectChange', () => {
            if (this.transform.dragging) this.transformChanged = true;
            this.updateLiveUI();
            this.invalidate();
        });
        this.transform.addEventListener('mouseUp', () => {
            if (this.transformChanged) {
                this.transformChanged = false;
                this.commit();
                this.refreshSelectionStats();
                this.refreshModifyPanel();
                this.refreshSceneList();
            }
            this.startedOnGizmo = false;
        });

        this.selectionHelper = new THREE.BoxHelper(new THREE.Object3D(), 0xffb15c);
        this.selectionHelper.visible = false;
        this.selectionHelper.material.transparent = true;
        this.selectionHelper.material.opacity = 0.9;
        this.selectionHelper.material.depthTest = false;
        this.selectionHelper.renderOrder = 999;
        this.scene.add(this.selectionHelper);

        this.raycaster = new THREE.Raycaster();
        this.mouse = new THREE.Vector2();

        this._onPointerDown = (e) => this.onPointerDown(e);
        this._onPointerUp = (e) => this.onPointerUp(e);
        this._onDoubleClick = (e) => this.onDoubleClick(e);
        this._onContextMenu = (e) => e.preventDefault();
        this._onResize = () => this.onResize();

        this.renderer.domElement.addEventListener('pointerdown', this._onPointerDown);
        this.renderer.domElement.addEventListener('pointerup', this._onPointerUp);
        this.renderer.domElement.addEventListener('dblclick', this._onDoubleClick);
        this.renderer.domElement.addEventListener('contextmenu', this._onContextMenu);
        window.addEventListener('resize', this._onResize);

        if (window.ResizeObserver) {
            this.resizeObserver = new ResizeObserver(() => this.onResize());
            this.resizeObserver.observe(this.container);
        }

        this.initVertexEditing();
        this.onResize();
    }

    configureOrbit() {
        this.orbit.enableDamping = true;
        this.orbit.dampingFactor = 0.08;
        this.orbit.rotateSpeed = 0.82;
        this.orbit.zoomSpeed = 0.9;
        this.orbit.panSpeed = 0.82;
        this.orbit.screenSpacePanning = true;
        this.orbit.zoomToCursor = true;
        this.orbit.minDistance = 4;
        this.orbit.maxDistance = 4500;
        this.orbit.mouseButtons = {
            LEFT: null,
            MIDDLE: THREE.MOUSE.PAN,
            RIGHT: THREE.MOUSE.ROTATE
        };
        this.orbit.touches = {
            ONE: THREE.TOUCH.ROTATE,
            TWO: THREE.TOUCH.DOLLY_PAN
        };

        this.setupShiftRotate();
    }

    // Shift + lewy przycisk myszy = ten sam obrót co standardowy (natywny OrbitControls).
    // OrbitControls przy wciśniętym Shift sam zamienia ROTATE na PAN, więc na czas
    // wciśnięcia chowamy flagę Shift przed jego wewnętrznym handlerem.
    setupShiftRotate() {
        const el = this.renderer.domElement;

        const isTyping = () => {
            const a = document.activeElement;
            return !!(a && (
                a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' ||
                a.tagName === 'SELECT' || a.isContentEditable
            ));
        };

        const arm = (e) => {
            // Zapamiętaj intencję addytywnego zaznaczenia, zanim zdarzenie
            // straci flagę Shift (poniżej) na potrzeby obrotu sceny.
            this._pointerAdditive = false;
            if (e.button !== 0 || !e.shiftKey || isTyping()) return;
            if (this.transform && this.transform.axis) return; // gizmo ma pierwszeństwo
            this._pointerAdditive = true;
            // OrbitControls ma zobaczyć zwykły obrót, bez modyfikatora Shift.
            try {
                Object.defineProperty(e, 'shiftKey', { value: false, configurable: true });
            } catch (err) { /* ignore */ }
            this.orbit.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
            this._shiftLeftRotating = true;
        };

        const disarm = () => {
            if (!this._shiftLeftRotating) return;
            this._shiftLeftRotating = false;
            this.orbit.mouseButtons.LEFT = null;
        };

        el.addEventListener('pointerdown', arm, true);
        el.addEventListener('pointerup', disarm, true);
        el.addEventListener('pointercancel', disarm, true);
        window.addEventListener('pointerup', disarm, true);
        window.addEventListener('blur', disarm);
    }

    createGrid() {
        this.gridGroup = new THREE.Group();
        this.gridGroup.name = '__grid';

        this._gridMinor = null;
        this._gridMajor = null;
        this._gridExtent = 400;
        this._gridPlane = 'xy';
        // Uwaga: faktyczny zasięg siatki jest wyliczany dynamicznie w
        // gridExtentForCamera() i rośnie wraz z oddalaniem widoku.

        const axes = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({
            vertexColors: true, transparent: true, opacity: 0.9, depthWrite: false
        }));
        axes.renderOrder = 2; // osie zawsze nad liniami siatki
        this._gridAxes = axes;
        this.gridGroup.add(axes);

        this.scene.add(this.gridGroup);
        this.rebuildGrid(this.snapSize);
    }

    // Zasięg siatki dopasowuje się do widoku (perspektywa: odległość kamery,
    // rzuty: zoom), żeby po oddaleniu scena nie kończyła się na krawędzi siatki.
    gridExtentForCamera() {
        const base = 400;
        const cam = this.activeCamera;
        if (!cam || !this.orbit) return base;

        let height;
        if (cam.isPerspectiveCamera) {
            const dist = cam.position.distanceTo(this.orbit.target);
            height = 2 * dist * Math.tan(rad(cam.fov || 45) / 2);
        } else {
            height = (cam.top - cam.bottom) / Math.max(0.0001, cam.zoom || 1);
        }
        const aspect = cam.aspect || 1;
        const span = Math.max(height, height * aspect);
        const needed = span * 0.75;

        let extent = base;
        while (extent < needed && extent < 51200) extent *= 2;
        return extent;
    }

    // Siatka dopasowuje się do wybranego kroku (1 mm, 5 mm, 10 mm…) oraz do zasięgu widoku.
    rebuildGrid(step) {
        if (!this.gridGroup) return;
        const req = Math.max(0.05, num(step, 1));
        const extent = this.gridExtentForCamera();
        this._gridExtent = extent;
        const nice = [0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 20, 25, 50, 100];
        let eff = req;
        for (const c of nice) {
            if (c < req - 1e-9) continue;
            eff = c;
            if (extent / eff <= 400) break;
        }
        if (extent / eff > 400) eff = extent / 400;

        const divisions = Math.max(2, Math.round(extent / eff));
        eff = extent / divisions;

        let majorDiv = Math.round(divisions / 10);
        if (majorDiv < 8) majorDiv = Math.round(divisions / 5);
        if (majorDiv < 8) majorDiv = Math.round(divisions / 2);
        majorDiv = Math.max(2, majorDiv);

        [this._gridMinor, this._gridMajor].forEach((g) => {
            if (!g) return;
            this.gridGroup.remove(g);
            if (g.geometry) g.geometry.dispose();
            if (g.material) g.material.dispose();
        });

        const minor = new THREE.GridHelper(extent, divisions, 0x3a4148, 0x2f353b);
        minor.material.transparent = true;
        minor.material.opacity = 0.28;
        minor.material.depthWrite = false;

        const major = new THREE.GridHelper(extent, majorDiv, 0x565e66, 0x4a525a);
        major.material.transparent = true;
        major.material.opacity = 0.62;
        major.material.depthWrite = false;

        this.gridGroup.add(minor);
        this.gridGroup.add(major);
        this._gridMinor = minor;
        this._gridMajor = major;
        this._gridStep = eff;

        // Zachowaj orientację siatki po zmianie kroku (pozioma lub pionowa).
        this.orientGridPlane(this._gridPlane || 'xy');
        this.updateViewportLabel();
        this.invalidate();
    }

    // Perspektywa / Góra / Dół — siatka pozioma (XY),
    // Przód / Tył — pionowa (XZ), Lewa / Prawa — pionowa (YZ).
    orientGridPlane(plane = 'xy') {
        if (!this.gridGroup) return;
        this._gridPlane = plane;

        const helpers = [
            [this._gridMinor, 0.03],
            [this._gridMajor, 0.015]
        ];

        for (const [g, off] of helpers) {
            if (!g) continue;
            if (plane === 'xz') {
                g.rotation.set(0, 0, 0);          // GridHelper domyślnie leży w XZ
                g.position.set(0, -off, 0);
            } else if (plane === 'yz') {
                g.rotation.set(0, 0, Math.PI / 2); // XZ -> YZ
                g.position.set(-off, 0, 0);
            } else {
                g.rotation.set(Math.PI / 2, 0, 0); // XZ -> XY (pozioma)
                g.position.set(0, 0, -off);
            }
        }

        this.rebuildGridAxes(plane);
        this.invalidate();
    }

    // Osie rysowane na płaszczyźnie aktualnej siatki.
    rebuildGridAxes(plane) {
        const axes = this._gridAxes;
        if (!axes) return;

        const E = Math.max(200, (this._gridExtent || 400) / 2);
        // THREE.Color przechowuje wartości liniowe — dzięki temu kolory
        // po konwersji do sRGB są tak samo żywe jak w interfejsie.
        const red = new THREE.Color(0xd64038);
        const green = new THREE.Color(0x52b86b);
        const blue = new THREE.Color(0x5794e6);
        const verts = [];
        const cols = [];

        const add = (a, b, color) => {
            verts.push(a[0], a[1], a[2], b[0], b[1], b[2]);
            cols.push(color.r, color.g, color.b, color.r, color.g, color.b);
        };

        if (plane === 'xz') {
            add([-E, 0, 0], [E, 0, 0], red);       // X w poziomie
            add([0, 0, -E], [0, 0, E], blue);      // Z w pionie
        } else if (plane === 'yz') {
            add([0, -E, 0], [0, E, 0], green);     // Y w poziomie
            add([0, 0, -E], [0, 0, E], blue);      // Z w pionie
        } else {
            add([-E, 0, 0.015], [E, 0, 0.015], red);
            add([0, -E, 0.015], [0, E, 0.015], green);
            add([0, 0, 0.02], [0, 0, 85], blue);   // słupek wysokości Z
        }

        axes.geometry.dispose();
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
        geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
        axes.geometry = geo;
    }

    buildBed() {
        if (this.bedGroup) {
            this.scene.remove(this.bedGroup);
            this.bedGroup.traverse((o) => {
                if (o.geometry) o.geometry.dispose();
                if (o.material) o.material.dispose();
            });
        }

        const group = new THREE.Group();
        group.name = '__printbed';
        const w = Math.max(10, num(this.bed.w, 220));
        const d = Math.max(10, num(this.bed.d, 220));
        const h = Math.max(10, num(this.bed.h, 250));

        const box = new THREE.Box3(
            new THREE.Vector3(-w / 2, -d / 2, 0),
            new THREE.Vector3(w / 2, d / 2, h)
        );
        const cage = new THREE.Box3Helper(box, 0x3f9f98);
        cage.material.transparent = true;
        cage.material.opacity = 0.34;
        cage.material.depthWrite = false;
        cage.renderOrder = 2;
        group.add(cage);

        const floorPts = [
            new THREE.Vector3(-w / 2, -d / 2, 0.01),
            new THREE.Vector3(w / 2, -d / 2, 0.01),
            new THREE.Vector3(w / 2, d / 2, 0.01),
            new THREE.Vector3(-w / 2, d / 2, 0.01)
        ];
        const floor = new THREE.LineLoop(
            new THREE.BufferGeometry().setFromPoints(floorPts),
            new THREE.LineBasicMaterial({ color: 0x4fb8ae, transparent: true, opacity: 0.62, depthWrite: false })
        );
        floor.renderOrder = 3;
        group.add(floor);

        group.visible = this.bed.visible;
        this.bedGroup = group;
        this.scene.add(group);
        this.invalidate();
    }

    /* ------------------------------------------------------------
       WIDOKI / KAMERY
       ------------------------------------------------------------ */
    setView(name, opts = {}) {
        const cfg = VIEWS[name];
        if (!cfg) return;

        this.view = name;
        const cam = cfg.ortho ? this.orthoCamera : this.perspCamera;

        if (this.activeCamera !== cam) {
            this.activeCamera = cam;
            if (this.transform) this.transform.camera = cam;
            if (this.orbit) this.orbit.object = cam;
        }

        const target = opts.resetTarget || !this.orbit
            ? new THREE.Vector3(cfg.target[0], cfg.target[1], cfg.target[2])
            : this.orbit.target.clone();

        cam.up.set(cfg.up[0], cfg.up[1], cfg.up[2]);
        const dir = new THREE.Vector3(cfg.dir[0], cfg.dir[1], cfg.dir[2]).normalize();
        const dist = cfg.ortho ? 520 : 380;
        cam.position.copy(target).addScaledVector(dir, dist);

        if (cfg.ortho) {
            cam.zoom = 1;
            cam.updateProjectionMatrix();
        } else {
            cam.aspect = Math.max(0.01, this.container.clientWidth / Math.max(1, this.container.clientHeight));
            cam.updateProjectionMatrix();
        }

        this.orbit.object = cam;
        this.orbit.target.copy(target);
        this.orbit.update();

        this.orientGridPlane(cfg.plane || 'xy');

        // Dopóki profil jest pusty, szkic podąża za aktualną siatką.
        if (this.profileDraft && !this.profileDraft.points.length) {
            this.profileDraft.plane = cfg.plane || 'xy';
        }
        if (this.profileDraft) this.syncProfilePanel();
        this.updateProfilePreview();
        this.updateProfileHud();

        this.syncViewUI();
        this.updateViewportLabel();
        this.syncRulerUI();
        this.invalidate();
    }

    syncViewUI() {
        document.querySelectorAll('[data-view]').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.view === this.view);
        });
    }

    updateViewportLabel() {
        const cfg = VIEWS[this.view] || VIEWS.persp;
        const el = $('viewport-label');
        if (!el) return;
        const grid = this.gridGroup && this.gridGroup.visible
            ? 'siatka ' + fmt(this._gridStep || this.snapSize || 1, 2) + ' mm'
            : 'siatka wyłączona';
        el.innerHTML = '<b>' + esc(cfg.label) + '</b>' +
            '<span class="vp-tag">' + (cfg.ortho ? 'ORTHO' : 'PERSP') + '</span>' +
            '<span class="vp-dot">•</span><span class="vp-gridinfo">' + grid + '</span>';
    }

    frameSelection(list) {
        const source = Array.isArray(list)
            ? list
            : (this.selectedObjects.length ? this.selectedObjects.slice() : this.objects);
        const box = this.getSceneBounds(source);
        if (!box || box.isEmpty()) {
            this.toast('Scena jest pusta — nie ma czego dopasować.', 'err');
            return;
        }

        const center = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3());
        const cfg = VIEWS[this.view] || VIEWS.persp;
        const maxDim = Math.max(size.x, size.y, size.z, 8);
        const dir = new THREE.Vector3(cfg.dir[0], cfg.dir[1], cfg.dir[2]).normalize();

        this.orbit.target.copy(center);

        if (cfg.ortho) {
            this.activeCamera.position.copy(center).addScaledVector(dir, maxDim * 3 + 160);
            this.activeCamera.zoom = clamp((ORTHO_HEIGHT * 0.48) / (maxDim * 1.55), 0.05, 30);
            this.activeCamera.updateProjectionMatrix();
        } else {
            const dist = (maxDim / 2) / Math.tan(rad(this.activeCamera.fov / 2)) * 1.75;
            this.activeCamera.position.copy(center).addScaledVector(dir, dist);
            this.activeCamera.lookAt(center);
        }

        this.orbit.update();
        this.invalidate();
    }

    getSceneBounds(list) {
        const arr = list || this.objects;
        if (!arr || !arr.length) return null;
        const box = new THREE.Box3();
        arr.forEach((o) => {
            o.updateMatrixWorld(true);
            box.expandByObject(o);
        });
        return box.isEmpty() ? null : box;
    }

    onResize() {
        if (!this.container) return;
        const w = this.container.clientWidth;
        const h = this.container.clientHeight;
        if (!w || !h) return;

        this.renderer.setSize(w, h);

        this.perspCamera.aspect = w / h;
        this.perspCamera.updateProjectionMatrix();

        const aspect = w / h;
        this.orthoCamera.left = -(ORTHO_HEIGHT / 2) * aspect;
        this.orthoCamera.right = (ORTHO_HEIGHT / 2) * aspect;
        this.orthoCamera.top = ORTHO_HEIGHT / 2;
        this.orthoCamera.bottom = -ORTHO_HEIGHT / 2;
        this.orthoCamera.updateProjectionMatrix();
        this.invalidate();
    }

    /* ------------------------------------------------------------
       INTERFEJS — BINDOWANIE
       ------------------------------------------------------------ */
    initUI() {
        document.querySelectorAll('.tab').forEach((tab) => {
            tab.addEventListener('click', () => this.setTab(tab.dataset.tab));
        });

        document.querySelectorAll('.rollout-head').forEach((head) => {
            head.addEventListener('click', () => {
                const roll = head.closest('.rollout');
                if (roll) roll.classList.toggle('collapsed');
            });
        });

        document.querySelectorAll('[data-tool]').forEach((btn) => {
            btn.addEventListener('click', () => this.setTool(btn.dataset.tool));
        });

        document.querySelectorAll('[data-view]').forEach((btn) => {
            btn.addEventListener('click', () => this.setView(btn.dataset.view));
        });

        document.querySelectorAll('[data-shading]').forEach((btn) => {
            btn.addEventListener('click', () => this.setShading(btn.dataset.shading));
        });

        this.initMenus();

        $('btn-undo').addEventListener('click', () => this.undo());
        $('btn-redo').addEventListener('click', () => this.redo());
        $('btn-duplicate').addEventListener('click', () => this.duplicateSelected());
        $('btn-delete').addEventListener('click', () => this.deleteSelected());
        $('btn-import').addEventListener('click', () => $('file-stl').click());
        $('btn-export').addEventListener('click', () => this.exportSTL('auto'));

        document.querySelectorAll('[data-prim]').forEach((btn) => {
            btn.addEventListener('click', () => this.selectPrimitive(btn.dataset.prim));
        });
        this.renderPrimitiveParams();
        this.initProfileEditor();

        $('btn-create-prim').addEventListener('click', () => this.createSelectedPrimitive());
        $('btn-create-poly').addEventListener('click', () => this.createFromPolyline());

        document.querySelectorAll('[data-bool]').forEach((btn) => {
            btn.addEventListener('click', () => this.performBoolean(btn.dataset.bool));
        });

        $('btn-import-stl').addEventListener('click', () => $('file-stl').click());
        $('btn-export-stl-panel').addEventListener('click', () => {
            this.exportSTL($('print-scope').value);
        });
        $('btn-analyze').addEventListener('click', () => this.runMeshAnalysis());
        $('btn-fit-bed').addEventListener('click', () => this.fitToBed());
        $('btn-drop').addEventListener('click', () => this.dropSelected());
        $('btn-center').addEventListener('click', () => this.centerSelected());

        $('bed-visible').addEventListener('change', (e) => this.setBedVisible(e.target.checked));
        ['bed-width', 'bed-depth', 'bed-height'].forEach((id) => {
            $(id).addEventListener('change', () => this.onBedFieldsChange());
        });

        $('btn-snap').addEventListener('click', () => this.setSnapEnabled(!this.snapEnabled));
        const onSnapSize = (e) => {
            this.snapSize = num(e.target.value, 1);
            this.updateTransformSnaps();
            this.syncSnapUI();
            this.rebuildGrid(this.snapSize);
        };
        $('snap-size').addEventListener('change', onSnapSize);
        $('snap-size-bar').addEventListener('change', onSnapSize);

        ['pos-x', 'pos-y', 'pos-z'].forEach((id) => {
            $(id).addEventListener('change', () => this.applyStatusPosition());
        });

        $('vp-grid').addEventListener('click', () => this.setGridVisible(!this.gridGroup.visible));
        $('vp-bed').addEventListener('click', () => this.setBedVisible(!this.bed.visible));
        $('vp-draw').addEventListener('click', () => this.setProfileDrawing());
        this.renderer.domElement.addEventListener('pointermove', (e) => this.onPointerMove(e));
        this.renderer.domElement.addEventListener('pointerleave', () => {
            if (!this.profileDrawMode) return;
            this._profileHover = null;
            this.updateProfilePreview();
        });

        $('empty-add-box').addEventListener('click', () => this.createSolidById('box'));
        $('empty-import').addEventListener('click', () => $('file-stl').click());

        $('btn-help').addEventListener('click', () => this.openHelp());
        $('modal-close').addEventListener('click', () => this.closeHelp());
        $('help-modal').addEventListener('click', (e) => {
            if (e.target === $('help-modal')) this.closeHelp();
        });

        $('file-stl').addEventListener('change', (e) => {
            const file = e.target.files && e.target.files[0];
            e.target.value = '';
            if (file) this.importSTLFile(file);
        });
        $('file-project').addEventListener('change', (e) => {
            const file = e.target.files && e.target.files[0];
            e.target.value = '';
            if (file) this.loadProjectFile(file);
        });
        $('file-project-merge').addEventListener('change', (e) => {
            const file = e.target.files && e.target.files[0];
            e.target.value = '';
            if (file) this.mergeFile(file);
        });

        this.initBackdropUI();

        // Renderowanie na żądanie: każde zdarzenie UI może zmienić scenę,
        // więc bezpiecznie żądamy klatki (rAF i tak scala wiele wywołań).
        ['click', 'change', 'input'].forEach((type) => {
            document.addEventListener(type, () => this.invalidate(), true);
        });

        document.addEventListener('pointerdown', (e) => {
            if (!e.target.closest || !e.target.closest('.menu')) this.closeMenus();
        }, true);

        window.addEventListener('keydown', (e) => this.onKeyDown(e));
    }

    initMenus() {
        const menus = Array.from(document.querySelectorAll('.menu'));

        menus.forEach((menu) => {
            const btn = menu.querySelector('.menu-btn');
            if (!btn) return;

            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const wasOpen = menu.classList.contains('open');
                this.closeMenus();
                if (!wasOpen) menu.classList.add('open');
            });

            menu.addEventListener('mouseenter', () => {
                if (document.querySelector('.menu.open') && !menu.classList.contains('open')) {
                    this.closeMenus();
                    menu.classList.add('open');
                }
            });
        });

        document.querySelectorAll('.dropdown [data-action]').forEach((item) => {
            item.addEventListener('click', () => {
                this.closeMenus();
                this.handleAction(item.dataset.action);
            });
        });

        document.querySelectorAll('.dropdown .dd-link').forEach((link) => {
            link.addEventListener('click', () => this.closeMenus());
        });
    }

    closeMenus() {
        document.querySelectorAll('.menu.open').forEach((m) => m.classList.remove('open'));
    }

    setTab(name) {
        this.activeTab = name;
        document.querySelectorAll('.tab').forEach((t) => {
            t.classList.toggle('active', t.dataset.tab === name);
        });
        document.querySelectorAll('.panel-content').forEach((p) => {
            p.classList.toggle('active', p.id === 'tab-' + name);
        });
        if (name === 'modify') {
            this.refreshModifyPanel();
            this.refreshSceneList();
        }
        if (name === 'objects') {
            this.refreshObjectsList();
        }
        if (name === 'create') {
            requestAnimationFrame(() => {
                this.syncProfilePanel();
                this.updateProfilePreview();
                this.updateProfileHud();
            });
        } else {
            this.updateProfilePreview();
        }
    }

    /* ------------------------------------------------------------
       WYBÓR I TWORZENIE BRYŁ PODSTAWOWYCH
       ------------------------------------------------------------ */
    selectPrimitive(type) {
        const rawType = String(type || '');
        const customId = rawType.startsWith('solid:') ? rawType.slice(6) : null;
        this._selectedSolidId = customId;
        this._selectedPrimType = customId ? 'solid' : rawType;
        document.querySelectorAll('[data-prim]').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.prim === type);
        });
        this.renderPrimitiveParams();
    }

    getCustomSolid(id) {
        return this.customSolids.find((solid) => solid.id === id) || null;
    }

    renderPrimitiveParams() {
        const host = $('prim-params');
        if (!host) return;

        if (this._selectedSolidId) {
            const solid = this.getCustomSolid(this._selectedSolidId);
            if (!solid) {
                host.innerHTML = '<div class="info-box">Nie znaleziono definicji bryły własnej.</div>';
                return;
            }
            let html = '';
            solid.params.forEach((d) => {
                const max = d.max != null ? ' max="' + d.max + '"' : '';
                const step = d.step != null ? d.step : (d.integer ? 1 : 0.1);
                html += '<div class="field-row"><label>' + esc(d.label) + '</label>' +
                    '<input class="num" type="number" id="solid-param-' + esc(d.key) + '"' +
                    ' data-solid-param="' + esc(d.key) + '" value="' + fmt(d.default, d.integer ? 0 : 2) +
                    '" min="' + d.min + '"' + max + ' step="' + step + '"></div>';
            });
            host.innerHTML = html || '<div class="info-box">Ta bryła nie ma parametrów.</div>';
            return;
        }

        if (!this._selectedPrimType) {
            host.innerHTML = this._solidsLoaded
                ? '<div class="info-box">Brak dostępnych brył. Dodaj pliki JSON do folderu <b>solids/</b> i odśwież stronę.</div>'
                : '<div class="info-box">Wczytywanie brył…</div>';
            return;
        }

        host.innerHTML = '';
    }

    createSelectedPrimitive() {
        if (!this._selectedSolidId) return;
        const solid = this.getCustomSolid(this._selectedSolidId);
        if (solid) this.createCustomSolid(solid, this.gatherPrimitiveParams());
    }

    gatherPrimitiveParams() {
        const solid = this._selectedSolidId ? this.getCustomSolid(this._selectedSolidId) : null;
        const out = {};
        if (!solid) return out;
        solid.params.forEach((d) => {
            const el = $('solid-param-' + d.key);
            let value = clamp(num(el ? el.value : d.default, d.default), d.min, d.max);
            if (d.integer) value = Math.round(value);
            out[d.key] = value;
        });
        return out;
    }

    normalizeSolidParam(raw, index) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            throw new Error('Nieprawidłowy parametr #' + (index + 1));
        }
        const key = String(raw.key || raw.id || ('p' + (index + 1))).trim();
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
            throw new Error('Nieprawidłowa nazwa parametru: ' + key);
        }
        const min = num(raw.min, 0);
        const max = Math.max(min, num(raw.max, 1000000));
        const integer = !!raw.integer;
        let def = num(raw.default != null ? raw.default : raw.value, integer ? Math.round(min) : min);
        def = clamp(def, min, max);
        if (integer) def = Math.round(def);
        return {
            key,
            label: String(raw.label || raw.name || key),
            default: def,
            min,
            max,
            step: Math.abs(num(raw.step, integer ? 1 : 0.1)) || (integer ? 1 : 0.1),
            integer
        };
    }

    normalizeSolidDefinition(raw, fallbackId) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            throw new Error('Definicja bryły musi być obiektem JSON.');
        }
        const recipe = raw.geometry || raw.recipe;
        if (!recipe || typeof recipe !== 'object') {
            throw new Error('Brak pola „geometry”.');
        }
        const id = String(raw.id || fallbackId || '').trim();
        if (!id) throw new Error('Brak pola „id”.');

        const params = Array.isArray(raw.params)
            ? raw.params.map((item, index) => this.normalizeSolidParam(item, index))
            : [];
        const seen = new Set();
        params.forEach((param) => {
            if (seen.has(param.key)) throw new Error('Powtórzony parametr: ' + param.key);
            seen.add(param.key);
        });

        return {
            id,
            name: String(raw.name || id),
            category: String(raw.category || 'Własne').trim() || 'Własne',
            description: String(raw.description || ''),
            color: /^#[0-9a-f]{6}$/i.test(String(raw.color || '')) ? String(raw.color) : '#8fb8c8',
            icon: typeof raw.icon === 'string' ? raw.icon : '',
            order: num(raw.order, 0),
            params,
            recipe: JSON.parse(JSON.stringify(recipe))
        };
    }

    async loadCustomSolids() {
        const loaded = [];
        try {
            const indexUrl = new URL('../solids/index.json', import.meta.url);
            const response = await fetch(indexUrl, { cache: 'no-store' });
            if (!response.ok) {
                console.warn('Katalog brył zwrócił HTTP ' + response.status + '.');
            } else {
                const manifest = await response.json();
                const entries = Array.isArray(manifest)
                    ? manifest
                    : (Array.isArray(manifest.files) ? manifest.files : []);
                const ids = new Set();

                for (const entry of entries) {
                    const fileName = typeof entry === 'string'
                        ? entry
                        : (entry && (entry.file || entry.path));
                    if (!fileName) continue;
                    try {
                        const fileUrl = new URL(fileName, indexUrl);
                        const fileResponse = await fetch(fileUrl, { cache: 'no-store' });
                        if (!fileResponse.ok) throw new Error('HTTP ' + fileResponse.status);
                        const data = await fileResponse.json();
                        const fallbackId = String(fileName).split('/').pop().replace(/\.json$/i, '');
                        const solid = this.normalizeSolidDefinition(data, fallbackId);
                        if (ids.has(solid.id)) throw new Error('Powtórzone id: ' + solid.id);
                        ids.add(solid.id);
                        loaded.push(solid);
                    } catch (err) {
                        console.warn('Nie udało się wczytać bryły „' + fileName + '”:', err);
                    }
                }
            }
        } catch (err) {
            console.warn('Nie udało się wczytać katalogu brył:', err);
        }

        this.customSolids = loaded;
        this._solidsLoaded = true;
        this.renderCustomSolids();
        this.renderMenuSolids();
        if (loaded.length) {
            this.toast('Wczytano bryły: ' + loaded.length + '.', 'ok');
        }
    }

    renderMenuSolids() {
        const host = $('menu-solid-list');
        if (!host) return;

        if (!this.customSolids.length) {
            host.innerHTML = '<div class="dd-info">' + (this._solidsLoaded ? 'Brak brył — dodaj pliki JSON.' : 'Wczytywanie brył…') + '</div>';
            return;
        }

        const groups = new Map();
        this.customSolids.forEach((solid) => {
            if (!groups.has(solid.category)) groups.set(solid.category, []);
            groups.get(solid.category).push(solid);
        });

        let html = '';
        groups.forEach((solids, category) => {
            solids.sort((a, b) => (a.order - b.order) || a.name.localeCompare(b.name, 'pl'));
            html += '<div class="dd-label">' + esc(category) + '</div>';
            solids.forEach((solid) => {
                html += '<button data-action="create-solid:' + esc(solid.id) + '"><span>' +
                    esc(solid.name) + '</span></button>';
            });
        });
        host.innerHTML = html;
        host.querySelectorAll('[data-action]').forEach((item) => {
            item.addEventListener('click', () => {
                this.closeMenus();
                this.handleAction(item.dataset.action);
            });
        });
    }

    renderCustomSolids() {
        const host = $('custom-solid-groups');
        if (!host) return;
        if (!this.customSolids.length) {
            host.innerHTML = this._solidsLoaded
                ? '<div class="info-box">Brak dostępnych brył. Dodaj pliki JSON do folderu <b>solids/</b> i odśwież stronę.</div>'
                : '<div class="info-box">Wczytywanie brył…</div>';
            this._selectedSolidId = null;
            this._selectedPrimType = null;
            this.renderPrimitiveParams();
            this.renderMenuSolids();
            return;
        }

        const groups = new Map();
        this.customSolids.forEach((solid) => {
            if (!groups.has(solid.category)) groups.set(solid.category, []);
            groups.get(solid.category).push(solid);
        });

        const defaultIcon = '<svg viewBox="0 0 24 24"><path d="M12 2.5 3.5 7.2v9.6L12 21.5l8.5-4.7V7.2z"/><path d="m3.5 7.2 8.5 4.8 8.5-4.8M12 12v9.5"/></svg>';
        let html = '';
        groups.forEach((solids, category) => {
            solids.sort((a, b) => (a.order - b.order) || a.name.localeCompare(b.name, 'pl'));
            html += '<div class="field-label solid-category-label">' + esc(category) + '</div>';
            html += '<div class="prim-grid">' + solids.map((solid) => {
                const icon = solid.icon
                    ? '<svg viewBox="0 0 24 24">' + solid.icon + '</svg>'
                    : defaultIcon;
                return '<button class="prim-btn" data-prim="solid:' + esc(solid.id) + '"' +
                    ' title="' + esc(solid.description || solid.name) + '">' +
                    icon + esc(solid.name) + '</button>';
            }).join('') + '</div>';
        });
        host.innerHTML = html;
        host.querySelectorAll('[data-prim]').forEach((btn) => {
            btn.addEventListener('click', () => this.selectPrimitive(btn.dataset.prim));
        });

        if (this._selectedSolidId && !this.getCustomSolid(this._selectedSolidId)) {
            this._selectedSolidId = null;
        }
        let selectedType = this._selectedSolidId ? 'solid:' + this._selectedSolidId : null;
        if (!selectedType) {
            const preferred = this.getCustomSolid('box') || this.customSolids[0];
            if (preferred) selectedType = 'solid:' + preferred.id;
        }
        if (selectedType) {
            this.selectPrimitive(selectedType);
        } else {
            this._selectedPrimType = null;
            this.renderPrimitiveParams();
        }
    }

    createCustomSolid(solid, rawParams, opts = {}) {
        if (!solid) return null;
        const params = {};
        solid.params.forEach((d) => {
            let value = rawParams && rawParams[d.key] != null ? num(rawParams[d.key], d.default) : d.default;
            value = clamp(value, d.min, d.max);
            if (d.integer) value = Math.round(value);
            params[d.key] = value;
        });

        const userData = {
            kind: 'solid',
            solidId: solid.id,
            solidName: solid.name,
            category: solid.category,
            description: solid.description,
            color: solid.color,
            params,
            paramDefs: JSON.parse(JSON.stringify(solid.params)),
            recipe: JSON.parse(JSON.stringify(solid.recipe))
        };

        let geometry;
        try {
            geometry = this.buildGeometry('solid', params, userData);
        } catch (err) {
            console.error(err);
            this.toast('Nie udało się utworzyć bryły „' + solid.name + '”: ' + err.message, 'err');
            return null;
        }
        if (!geometry) return null;

        const mesh = this.createMeshObject(geometry, userData);
        this.placeOnBed(mesh);
        this.selectObject(mesh, { silent: true });
        this.refreshAll();
        if (!opts.silent) {
            this.commit();
            this.toast('Dodano: ' + solid.name, 'ok');
        }
        return mesh;
    }

    createSolidById(id, opts = {}) {
        const solid = this.getCustomSolid(id);
        if (solid) {
            const params = {};
            solid.params.forEach((def) => { params[def.key] = def.default; });
            return this.createCustomSolid(solid, params, opts);
        }
        return this.createPrimitive(id, opts);
    }

    /* ------------------------------------------------------------
       NARZĘDZIA TRANSFORMACJI / SNAP
       ------------------------------------------------------------ */
    isTransformTool(tool = this.tool) {
        return tool === 'move' || tool === 'rotate' || tool === 'scale';
    }

    setTool(tool) {
        this.tool = tool;
        document.querySelectorAll('[data-tool]').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.tool === tool);
        });

        if (tool === 'ruler') {
            if (this.profileDrawMode) this.setProfileDrawing(false);
            if (this.vertexEditEnabled) this.toggleVertexEdit(false);
            this.transform.detach();
            this._rulerHover = null;
            this.updateRulerPreview();
            this.renderer.domElement.style.cursor = 'crosshair';
        } else {
            this.endRulerDrag(false);
            this._rulerHover = null;
            this._rulerClick = null;
            this.updateRulerPreview();
            this.renderer.domElement.style.cursor = '';
        }

        // W trybie punktów gizmo należy do wybranego wierzchołka, nie do obiektu.
        if (this.vertexEditEnabled && tool !== 'ruler') {
            this.transform.detach();
            this.syncVertexGizmo();
            this.syncRulerUI();
            return;
        }

        if (tool === 'select' || tool === 'ruler') {
            this.transform.detach();
        } else {
            const mode = tool === 'move' ? 'translate' : tool;
            this.transform.setMode(mode);
            if (this.selected && this.selectedObjects.length === 1 && this.selected.visible !== false) {
                this.transform.attach(this.selected);
            } else {
                this.transform.detach();
            }
        }

        this.syncRulerUI();
        this.invalidate();
    }

    updateTransformSnaps() {
        const on = this.snapEnabled;
        this.transform.setTranslationSnap(on ? this.snapSize : null);
        this.transform.setRotationSnap(on ? rad(15) : null);
        this.transform.setScaleSnap(on ? 0.05 : null);
    }

    setSnapEnabled(v) {
        this.snapEnabled = !!v;
        this.updateTransformSnaps();
        this.syncSnapUI();
    }

    syncSnapUI() {
        const btn = $('btn-snap');
        if (btn) {
            btn.classList.toggle('active', this.snapEnabled);
            const label = $('snap-label');
            if (label) label.textContent = this.snapEnabled ? 'Siatka: ' + fmt(this.snapSize, 1) + ' mm' : 'Snap wył.';
        }
        ['snap-size', 'snap-size-bar'].forEach((id) => {
            const el = $(id);
            if (el) el.value = String(this.snapSize);
        });
    }

    /* ------------------------------------------------------------
       LINIJKA / POMIAR ODLEGŁOŚCI
       ------------------------------------------------------------ */
    initRuler() {
        if (this.rulerGroup) return;

        const group = new THREE.Group();
        group.name = '__ruler';
        this.rulerGroup = group;

        const lineMat = new THREE.LineBasicMaterial({
            color: 0xffb15c, transparent: true, opacity: 0.96,
            depthTest: false, depthWrite: false, toneMapped: false
        });
        const line = new THREE.Line(new THREE.BufferGeometry(), lineMat);
        line.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
        line.frustumCulled = false;
        line.renderOrder = 30;
        line.visible = false;
        group.add(line);
        this.rulerLine = line;

        this._rulerMarkerGeo = new THREE.SphereGeometry(1, 14, 10);
        this.rulerMarkers = [0xffb15c, 0x62e4ff].map((color) => {
            const material = new THREE.MeshBasicMaterial({
                color, depthTest: false, depthWrite: false,
                transparent: true, opacity: 0.98, toneMapped: false
            });
            const marker = new THREE.Mesh(this._rulerMarkerGeo, material);
            marker.visible = false;
            marker.frustumCulled = false;
            marker.renderOrder = 31;
            group.add(marker);
            return marker;
        });

        this.scene.add(group);

        const preview = new THREE.Group();
        preview.name = '__rulerpreview';
        preview.visible = false;
        this.scene.add(preview);
        this.rulerPreviewGroup = preview;

        const previewLine = new THREE.Line(
            new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3)),
            new THREE.LineDashedMaterial({
                color: 0xffd49a, dashSize: 2.5, gapSize: 2,
                transparent: true, opacity: 0.72,
                depthTest: false, depthWrite: false, toneMapped: false
            })
        );
        previewLine.frustumCulled = false;
        previewLine.renderOrder = 29;
        previewLine.visible = false;
        preview.add(previewLine);
        this._rulerPreviewLine = previewLine;

        const previewMarker = new THREE.Mesh(
            this._rulerMarkerGeo,
            new THREE.MeshBasicMaterial({
                color: 0xffd49a, depthTest: false, depthWrite: false,
                transparent: true, opacity: 0.72, toneMapped: false
            })
        );
        previewMarker.frustumCulled = false;
        previewMarker.renderOrder = 30;
        preview.add(previewMarker);
        this._rulerPreviewMarker = previewMarker;

        const el = this.renderer.domElement;
        const down = (e) => this.onRulerPointerDown(e);
        const move = (e) => this.onRulerPointerMove(e);
        const up = (e) => this.onRulerPointerUp(e);
        const cancel = () => this.endRulerDrag();
        const leave = () => this.onRulerPointerLeave();
        el.addEventListener('pointerdown', down, true);
        el.addEventListener('pointermove', move, true);
        el.addEventListener('pointerup', up, true);
        el.addEventListener('pointercancel', cancel, true);
        el.addEventListener('pointerleave', leave, true);

        const clear = $('btn-ruler-clear');
        if (clear) clear.addEventListener('click', () => this.clearRuler());

        this.syncRulerUI();
    }

    rulerViewConfig() {
        return VIEWS[this.view] || VIEWS.persp;
    }

    rulerSnapValue(value) {
        if (!this.snapEnabled) return value;
        const step = Math.max(0.05, num(this.snapSize, 1));
        return Math.round(value / step) * step;
    }

    rulerPointOnViewPlane(e, planeName, preserve) {
        this.updateMouseFromEvent(e);
        this.raycaster.setFromCamera(this.mouse, this.activeCamera);
        const plane = planeName || 'xy';
        const basis = this.profilePlaneBasis(plane);
        const hit = new THREE.Vector3();
        if (!this.raycaster.ray.intersectPlane(new THREE.Plane(basis.n, 0), hit)) return null;

        const u = this.rulerSnapValue(hit.dot(basis.u));
        const v = this.rulerSnapValue(hit.dot(basis.v));
        const out = preserve ? preserve.clone() : new THREE.Vector3();
        if (plane === 'xz') {
            out.x = u;
            out.z = v;
            if (!preserve) out.y = 0;
        } else if (plane === 'yz') {
            out.y = u;
            out.z = v;
            if (!preserve) out.x = 0;
        } else {
            out.x = u;
            out.y = v;
            if (!preserve) out.z = 0;
        }
        return out;
    }

    rulerPointInPerspective(e, existing) {
        this.updateMouseFromEvent(e);
        this.raycaster.setFromCamera(this.mouse, this.activeCamera);

        if (existing) {
            const normal = new THREE.Vector3();
            this.activeCamera.getWorldDirection(normal);
            const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, existing);
            const hit = new THREE.Vector3();
            return this.raycaster.ray.intersectPlane(plane, hit) ? hit : null;
        }

        const visibleObjects = this.objects.filter((o) => o.visible !== false);
        const hits = this.raycaster.intersectObjects(visibleObjects, false);
        if (hits.length) return hits[0].point.clone();

        const ground = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
        const hit = new THREE.Vector3();
        if (this.raycaster.ray.intersectPlane(ground, hit)) {
            hit.x = this.rulerSnapValue(hit.x);
            hit.y = this.rulerSnapValue(hit.y);
            return hit;
        }

        if (this.orbit) {
            const normal = new THREE.Vector3();
            this.activeCamera.getWorldDirection(normal);
            const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, this.orbit.target);
            const fallback = new THREE.Vector3();
            if (this.raycaster.ray.intersectPlane(plane, fallback)) return fallback;
        }
        return null;
    }

    rulerPointFromEvent(e, existing) {
        const cfg = this.rulerViewConfig();
        if (cfg.ortho) return this.rulerPointOnViewPlane(e, cfg.plane || 'xy', existing);
        return this.rulerPointInPerspective(e, existing);
    }

    pickRulerHandle(e) {
        if (!this.rulerPoints.some(Boolean)) return -1;
        const rect = this.renderer.domElement.getBoundingClientRect();
        if (!rect.width || !rect.height) return -1;
        const px = e.clientX - rect.left;
        const py = e.clientY - rect.top;
        const camera = this.activeCamera;
        const v = new THREE.Vector3();
        let best = -1;
        let bestDist = 11;
        this.rulerPoints.forEach((point, index) => {
            if (!point) return;
            v.copy(point).project(camera);
            if (v.z < -1 || v.z > 1) return;
            const sx = (v.x * 0.5 + 0.5) * rect.width;
            const sy = (-v.y * 0.5 + 0.5) * rect.height;
            const dist = Math.hypot(sx - px, sy - py);
            if (dist <= bestDist) {
                bestDist = dist;
                best = index;
            }
        });
        return best;
    }

    onRulerPointerDown(e) {
        if (this.tool !== 'ruler' || this.profileDrawMode || e.button !== 0) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (this.orbit) {
            this.orbit.mouseButtons.LEFT = null;
            this._shiftLeftRotating = false;
        }
        const handle = this.pickRulerHandle(e);
        if (handle >= 0) {
            this.beginRulerDrag(handle, e);
            return;
        }
        this._rulerClick = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
    }

    onRulerPointerMove(e) {
        if (this.tool !== 'ruler' || this.profileDrawMode) return;
        if (this._rulerDrag) {
            e.stopImmediatePropagation();
            this.updateRulerDrag(e);
            return;
        }
        const handle = this.pickRulerHandle(e);
        this.renderer.domElement.style.cursor = handle >= 0 ? 'grab' : 'crosshair';
        this._rulerHover = this.rulerPointFromEvent(e);
        this.updateRulerPreview();
    }

    onRulerPointerUp(e) {
        if (this._rulerDrag) {
            e.stopImmediatePropagation();
            this.endRulerDrag();
            return;
        }
        if (this.tool !== 'ruler' || !this._rulerClick || e.button !== 0) return;
        const click = this._rulerClick;
        this._rulerClick = null;
        const moved = Math.hypot(e.clientX - click.x, e.clientY - click.y);
        if (moved > 4) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        this.addRulerPoint(e);
    }

    onRulerPointerLeave() {
        if (this._rulerDrag) return;
        this._rulerHover = null;
        this.updateRulerPreview();
        if (this.tool === 'ruler') this.renderer.domElement.style.cursor = 'crosshair';
    }

    addRulerPoint(e) {
        const point = this.rulerPointFromEvent(e);
        if (!point) return;

        if (!this.rulerPoints[0]) {
            this.rulerPoints[0] = point;
        } else if (!this.rulerPoints[1]) {
            this.rulerPoints[1] = point;
            const dist = this.rulerPoints[0].distanceTo(point);
            this.toast('Pomiar: ' + fmt(dist, 2) + ' mm', 'ok');
        } else {
            this.toast('Pomiar jest gotowy. Przeciągnij punkty albo użyj „Kasuj wynik”.');
            return;
        }

        this._rulerHover = null;
        this.updateRulerVisuals();
        this.updateRulerPreview();
    }

    beginRulerDrag(index, e) {
        const point = this.rulerPoints[index];
        if (!point) return;
        const cfg = this.rulerViewConfig();
        const drag = {
            index,
            pointerId: e.pointerId,
            ortho: !!cfg.ortho,
            planeName: cfg.plane || 'xy',
            anchor: point.clone(),
            plane: null,
            offset: new THREE.Vector3(),
            moved: false
        };

        if (!drag.ortho) {
            const normal = new THREE.Vector3();
            this.activeCamera.getWorldDirection(normal);
            drag.plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, point);
            this.updateMouseFromEvent(e);
            this.raycaster.setFromCamera(this.mouse, this.activeCamera);
            const hit = new THREE.Vector3();
            if (this.raycaster.ray.intersectPlane(drag.plane, hit)) {
                drag.offset.copy(point).sub(hit);
            }
        }

        this._rulerDrag = drag;
        this._rulerHover = null;
        this.updateRulerPreview();
        try { this.renderer.domElement.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
        if (this.orbit) this.orbit.enabled = false;
        this.renderer.domElement.style.cursor = 'grabbing';
    }

    updateRulerDrag(e) {
        const drag = this._rulerDrag;
        if (!drag) return;
        const point = this.rulerPoints[drag.index];
        if (!point) return;

        let next = null;
        if (drag.ortho) {
            next = this.rulerPointOnViewPlane(e, drag.planeName, drag.anchor);
        } else {
            this.updateMouseFromEvent(e);
            this.raycaster.setFromCamera(this.mouse, this.activeCamera);
            const hit = new THREE.Vector3();
            if (!this.raycaster.ray.intersectPlane(drag.plane, hit)) return;
            next = hit.add(drag.offset);
            if (this.snapEnabled) {
                next.x = this.rulerSnapValue(next.x);
                next.y = this.rulerSnapValue(next.y);
                next.z = this.rulerSnapValue(next.z);
            }
        }

        if (!next) return;
        point.copy(next);
        drag.moved = true;
        this.updateRulerVisuals();
    }

    endRulerDrag() {
        const drag = this._rulerDrag;
        if (!drag) return;
        this._rulerDrag = null;
        try { this.renderer.domElement.releasePointerCapture(drag.pointerId); } catch (err) { /* ignore */ }
        if (this.orbit) this.orbit.enabled = true;
        if (this.tool === 'ruler') this.renderer.domElement.style.cursor = 'crosshair';
        this._rulerHover = null;
        this.updateRulerVisuals();
        this.updateRulerPreview();
    }

    updateRulerVisuals() {
        const [a, b] = this.rulerPoints;
        this.rulerMarkers.forEach((marker, index) => {
            const point = this.rulerPoints[index];
            marker.visible = !!point;
            if (point) marker.position.copy(point);
        });

        if (this.rulerLine) {
            const geometry = this.rulerLine.geometry;
            const attr = geometry.getAttribute('position');
            if (a && b) {
                attr.setXYZ(0, a.x, a.y, a.z);
                attr.setXYZ(1, b.x, b.y, b.z);
                attr.needsUpdate = true;
                geometry.computeBoundingSphere();
                this.rulerLine.visible = true;
            } else {
                this.rulerLine.visible = false;
            }
        }

        this.syncRulerUI();
        this.updateRulerLabel();
        this.invalidate();
    }

    updateRulerPreview() {
        const group = this.rulerPreviewGroup;
        if (!group) return;
        const hover = this._rulerHover;
        const show = this.tool === 'ruler' && !this.profileDrawMode && !this._rulerDrag &&
            !!hover && !this.rulerPoints[1];
        group.visible = show;
        if (!show) return;

        if (this._rulerPreviewMarker) {
            this._rulerPreviewMarker.position.copy(hover);
        }
        if (this._rulerPreviewLine) {
            const a = this.rulerPoints[0];
            if (a) {
                const attr = this._rulerPreviewLine.geometry.getAttribute('position');
                attr.setXYZ(0, a.x, a.y, a.z);
                attr.setXYZ(1, hover.x, hover.y, hover.z);
                attr.needsUpdate = true;
                this._rulerPreviewLine.computeLineDistances();
                this._rulerPreviewLine.visible = true;
            } else {
                this._rulerPreviewLine.visible = false;
            }
        }
        this.invalidate();
    }

    updateRulerMarkerScales() {
        const rect = this.renderer.domElement.getBoundingClientRect();
        if (!rect.height) return;
        const camera = this.activeCamera;
        const scaleAt = (point) => {
            let worldPerPixel;
            if (camera.isPerspectiveCamera) {
                const dist = camera.position.distanceTo(point);
                worldPerPixel = 2 * dist * Math.tan(rad(camera.fov / 2)) / rect.height;
            } else {
                worldPerPixel = (camera.top - camera.bottom) / camera.zoom / rect.height;
            }
            return Math.max(0.02, worldPerPixel * 6);
        };

        this.rulerMarkers.forEach((marker) => {
            if (!marker.visible) return;
            marker.scale.setScalar(scaleAt(marker.position));
        });
        if (this._rulerPreviewMarker && this.rulerPreviewGroup && this.rulerPreviewGroup.visible) {
            this._rulerPreviewMarker.scale.setScalar(scaleAt(this._rulerPreviewMarker.position));
        }
    }

    updateRulerLabel() {
        const label = $('ruler-label');
        if (!label) return;
        const [a, b] = this.rulerPoints;
        if (!a || !b) {
            label.classList.remove('visible');
            return;
        }

        const rect = this.renderer.domElement.getBoundingClientRect();
        if (!rect.width || !rect.height) {
            label.classList.remove('visible');
            return;
        }
        const mid = a.clone().add(b).multiplyScalar(0.5).project(this.activeCamera);
        const x = (mid.x * 0.5 + 0.5) * rect.width;
        const y = (-mid.y * 0.5 + 0.5) * rect.height;
        if (mid.z < -1 || mid.z > 1 ||
            x < 0 || x > rect.width || y < 0 || y > rect.height) {
            label.classList.remove('visible');
            return;
        }

        label.textContent = fmt(a.distanceTo(b), 2) + ' mm';
        label.style.left = x + 'px';
        label.style.top = y + 'px';
        label.classList.add('visible');
    }

    syncRulerUI() {
        const hud = $('ruler-hud');
        if (!hud) return;
        const [a, b] = this.rulerPoints || [];
        const active = this.tool === 'ruler' || !!(a || b);
        hud.classList.toggle('visible', active);

        const value = $('ruler-value');
        const delta = $('ruler-delta');
        const hint = $('ruler-hint');
        const clear = $('btn-ruler-clear');
        if (clear) clear.disabled = !(a || b);

        const cfg = this.rulerViewConfig();
        const plane = String(cfg.plane || 'xy').toUpperCase();
        if (a && b) {
            if (value) value.textContent = fmt(a.distanceTo(b), 2) + ' mm';
            if (delta) {
                delta.textContent = 'ΔX ' + fmt(b.x - a.x, 2) +
                    ' · ΔY ' + fmt(b.y - a.y, 2) +
                    ' · ΔZ ' + fmt(b.z - a.z, 2);
            }
            if (hint) hint.textContent = 'Przeciągnij punkt A/B, aby skorygować';
            return;
        }

        if (a) {
            if (value) value.textContent = 'Punkt A ustawiony';
            if (delta) {
                delta.textContent = 'A: ' + fmt(a.x, 1) + ', ' + fmt(a.y, 1) + ', ' + fmt(a.z, 1) + ' mm';
            }
            if (hint) {
                hint.textContent = cfg.ortho
                    ? 'Kliknij punkt B na siatce ' + plane
                    : 'Kliknij punkt B na modelu lub siatce';
            }
            return;
        }

        if (value) value.textContent = 'Kliknij punkt A';
        if (delta) delta.textContent = '';
        if (hint) {
            hint.textContent = cfg.ortho
                ? 'Rzut: punkty na siatce ' + plane
                : 'Perspektywa: punkty 3D na modelu lub siatce';
        }
    }

    clearRuler() {
        this.rulerPoints = [null, null];
        this._rulerHover = null;
        this._rulerClick = null;
        this.endRulerDrag();
        if (this.rulerMarkers) this.rulerMarkers.forEach((marker) => { marker.visible = false; });
        if (this.rulerLine) this.rulerLine.visible = false;
        this.updateRulerVisuals();
        this.updateRulerPreview();
        this.toast('Usunięto pomiar linijki.', 'ok');
    }

    /* ------------------------------------------------------------
       CIENIOWANIE / SIATKA / POLE ROBOCZE
       ------------------------------------------------------------ */
    setShading(mode) {
        this.shading = mode;
        this.objects.forEach((o) => this.applyShadingToMesh(o));
        this.syncShadingUI();
        this.invalidate();
    }

    syncShadingUI() {
        document.querySelectorAll('[data-shading]').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.shading === this.shading);
        });
    }

    applyShadingToMesh(mesh) {
        if (!mesh) return;
        const edges = mesh.getObjectByName('__edges');
        if (edges) {
            edges.visible = this.shading === 'edges';
            const on = this.selectedObjects.includes(mesh);
            edges.material.color.setHex(on ? 0xffb15c : 0x0c0f12);
            edges.material.opacity = on ? 1 : 0.55;
        }
        if (mesh.material) {
            mesh.material.wireframe = this.shading === 'wire';
            mesh.material.needsUpdate = true;
        }
        this.invalidate();
    }

    setGridVisible(v) {
        if (!this.gridGroup) return;
        this.gridGroup.visible = !!v;
        this.syncVpTools();
        this.updateViewportLabel();
        this.invalidate();
        this.toast(v ? 'Siatka widoczna.' : 'Siatka ukryta.');
    }

    setBedVisible(v) {
        this.bed.visible = !!v;
        if (this.bedGroup) this.bedGroup.visible = this.bed.visible;
        this.syncBedUI();
        this.syncVpTools();
        this.invalidate();
        this.toast(v ? 'Pole robocze widoczne.' : 'Pole robocze ukryte.');
    }

    syncBedUI() {
        const setVal = (id, v) => {
            const el = $(id);
            if (el && document.activeElement !== el) el.value = fmt(v, 0);
        };
        setVal('bed-width', this.bed.w);
        setVal('bed-depth', this.bed.d);
        setVal('bed-height', this.bed.h);
        const chk = $('bed-visible');
        if (chk) chk.checked = this.bed.visible;
    }

    syncVpTools() {
        const grid = $('vp-grid');
        const bed = $('vp-bed');
        const draw = $('vp-draw');
        if (grid) grid.classList.toggle('active', !!(this.gridGroup && this.gridGroup.visible));
        if (bed) bed.classList.toggle('active', !!this.bed.visible);
        if (draw) draw.classList.toggle('active', !!this.profileDrawMode);
    }

    onBedFieldsChange() {
        this.bed.w = clamp(num($('bed-width').value, 220), 10, 2000);
        this.bed.d = clamp(num($('bed-depth').value, 220), 10, 2000);
        this.bed.h = clamp(num($('bed-height').value, 250), 10, 2000);
        this.buildBed();
        this.syncBedUI();
    }

    openHelp() {
        $('help-modal').classList.add('open');
    }

    closeHelp() {
        $('help-modal').classList.remove('open');
    }

    /* ------------------------------------------------------------
       OBRAZ TŁA (JPG) NA PŁASZCZYŹNIE ROBOCZEJ
       ------------------------------------------------------------ */
    initBackdrop() {
        if (this.backdropGroup) return;
        this.backdropGroup = new THREE.Group();
        this.backdropGroup.name = '__backdrop';
        this.scene.add(this.backdropGroup);
    }

    initBackdropUI() {
        const modal = $('backdrop-modal');
        if (!modal) return;

        $('backdrop-close').addEventListener('click', () => this.closeBackdropDialog());
        $('backdrop-cancel').addEventListener('click', () => this.closeBackdropDialog());
        $('backdrop-apply').addEventListener('click', () => this.applyBackdropDialog());
        $('backdrop-delete').addEventListener('click', () => {
            this.removeBackdrop();
            this.closeBackdropDialog();
        });
        $('backdrop-pick').addEventListener('click', () => $('file-backdrop').click());
        $('file-backdrop').addEventListener('change', (e) => {
            const file = e.target.files && e.target.files[0];
            e.target.value = '';
            if (file) this.loadBackdropFile(file);
        });
        $('backdrop-plane').addEventListener('change', () => this.updateBackdropInfo());
        $('backdrop-aspect').addEventListener('change', () => this.onBackdropSizeInput('width'));
        $('backdrop-width').addEventListener('input', () => this.onBackdropSizeInput('width'));
        $('backdrop-height').addEventListener('input', () => this.onBackdropSizeInput('height'));
        ['backdrop-offset-x', 'backdrop-offset-y', 'backdrop-opacity'].forEach((id) => {
            $(id).addEventListener('input', () => this.updateBackdropInfo());
        });
        modal.addEventListener('click', (e) => {
            if (e.target === modal) this.closeBackdropDialog();
        });

        $('backdrop-hud').addEventListener('click', (e) => {
            if (e.target.closest('#backdrop-hud-remove')) {
                e.stopPropagation();
                this.removeBackdrop();
                return;
            }
            this.openBackdropDialog();
        });

        this.syncBackdropUI();
    }

    backdropBasis(plane = this.backdrop.plane) {
        if (plane === 'xz') {
            return {
                right: new THREE.Vector3(1, 0, 0),
                up: new THREE.Vector3(0, 0, 1),
                depth: new THREE.Vector3(0, 0.08, 0),
                edges: 'szerokość wzdłuż X, wysokość wzdłuż Z'
            };
        }
        if (plane === 'yz') {
            return {
                right: new THREE.Vector3(0, -1, 0),
                up: new THREE.Vector3(0, 0, 1),
                depth: new THREE.Vector3(0.08, 0, 0),
                edges: 'szerokość wzdłuż Y, wysokość wzdłuż Z'
            };
        }
        return {
            right: new THREE.Vector3(1, 0, 0),
            up: new THREE.Vector3(0, 1, 0),
            depth: new THREE.Vector3(0, 0, -0.08),
            edges: 'szerokość wzdłuż X, wysokość wzdłuż Y'
        };
    }

    backdropViewForPlane(plane) {
        if (plane === 'xz') return 'front';
        if (plane === 'yz') return 'left';
        return 'top';
    }

    ensureBackdropMesh() {
        if (this.backdrop.mesh) return this.backdrop.mesh;

        const geo = new THREE.PlaneGeometry(1, 1);
        const mat = new THREE.MeshBasicMaterial({
            transparent: true,
            opacity: this.backdrop.opacity / 100,
            side: THREE.DoubleSide,
            depthWrite: false,
            toneMapped: false
        });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.name = '__backdropimage';
        mesh.renderOrder = -1;
        this.backdropGroup.add(mesh);
        this.backdrop.mesh = mesh;
        return mesh;
    }

    setBackdropTexture(img) {
        const mesh = this.ensureBackdropMesh();
        if (this.backdrop.texture) this.backdrop.texture.dispose();

        const tex = new THREE.Texture(img);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = this.renderer.capabilities.getMaxAnisotropy
            ? this.renderer.capabilities.getMaxAnisotropy()
            : 1;
        tex.needsUpdate = true;

        this.backdrop.texture = tex;
        mesh.material.map = tex;
        mesh.material.needsUpdate = true;
    }

    applyBackdropTransform() {
        const mesh = this.backdrop.mesh;
        if (!mesh) return;
        this.invalidate();

        const b = this.backdropBasis(this.backdrop.plane);
        const normal = new THREE.Vector3().crossVectors(b.right, b.up);
        const rot = new THREE.Matrix4().makeBasis(b.right, b.up, normal);
        mesh.quaternion.setFromRotationMatrix(rot);
        mesh.position.copy(b.depth)
            .addScaledVector(b.right, num(this.backdrop.offsetX, 0))
            .addScaledVector(b.up, num(this.backdrop.offsetY, 0));
        mesh.scale.set(
            Math.max(0.1, num(this.backdrop.width, 120)),
            Math.max(0.1, num(this.backdrop.height, 90)),
            1
        );
        mesh.material.opacity = clamp(num(this.backdrop.opacity, 65) / 100, 0.05, 1);
        mesh.visible = this.backdrop.visible;
        mesh.updateMatrixWorld(true);
    }

    syncBackdropUI() {
        const d = this.backdrop;
        const has = !!d.mesh;

        const hud = $('backdrop-hud');
        if (hud) {
            hud.classList.toggle('visible', has);
            hud.classList.toggle('is-hidden', has && !d.visible);
            if (has) {
                $('backdrop-hud-plane').textContent = d.plane.toUpperCase();
                $('backdrop-hud-size').textContent = fmt(d.width, 1) + ' × ' + fmt(d.height, 1) + ' mm';
                hud.title = (d.fileName || 'Obraz tła') + ' — kliknij, aby zmienić ustawienia';
            }
        }

        document.querySelectorAll('.needs-backdrop').forEach((btn) => {
            btn.disabled = !has;
        });
        const toggleLabel = $('backdrop-toggle-label');
        if (toggleLabel) toggleLabel.textContent = d.visible ? 'Ukryj obraz tła' : 'Pokaż obraz tła';
    }

    openBackdropDialog() {
        const modal = $('backdrop-modal');
        if (!modal) return;

        const d = this.backdrop;
        this._backdropDraft = {
            img: d.image,
            src: d.src,
            fileName: d.fileName,
            aspect: d.aspect
        };

        $('backdrop-file').textContent = d.fileName || 'nie wybrano pliku';
        const preview = $('backdrop-preview');
        const empty = $('backdrop-preview-empty');
        if (d.src) {
            preview.src = d.src;
            preview.hidden = false;
            empty.hidden = true;
        } else {
            preview.removeAttribute('src');
            preview.hidden = true;
            empty.hidden = false;
        }

        $('backdrop-plane').value = d.plane;
        $('backdrop-width').value = fmt(d.width, 1);
        $('backdrop-height').value = fmt(d.height, 1);
        $('backdrop-offset-x').value = fmt(d.offsetX, 1);
        $('backdrop-offset-y').value = fmt(d.offsetY, 1);
        $('backdrop-opacity').value = fmt(d.opacity, 0);
        $('backdrop-aspect').checked = d.lockAspect !== false;
        $('backdrop-switch-view').checked = true;
        $('backdrop-delete').disabled = !d.mesh;
        $('backdrop-apply').textContent = d.mesh ? 'Zastosuj zmiany' : 'Dodaj obraz';

        this.updateBackdropInfo();
        modal.classList.add('open');
    }

    closeBackdropDialog() {
        const modal = $('backdrop-modal');
        if (modal) modal.classList.remove('open');
        this._backdropDraft = null;
    }

    loadBackdropFile(file) {
        if (!file) return;
        if (!/^image\/jpe?g$/i.test(file.type) && !/\.jpe?g$/i.test(file.name)) {
            this.toast('Wybierz plik JPG (JPEG).', 'err');
            return;
        }

        const reader = new FileReader();
        reader.onload = () => {
            const src = String(reader.result || '');
            const img = new Image();
            img.onload = () => this.onBackdropImageLoaded(img, src, file.name);
            img.onerror = () => this.toast('Nie udało się odczytać obrazu JPG.', 'err');
            img.src = src;
        };
        reader.onerror = () => this.toast('Nie udało się wczytać pliku.', 'err');
        reader.readAsDataURL(file);
    }

    onBackdropImageLoaded(img, src, fileName) {
        if (!this._backdropDraft) this._backdropDraft = {};
        const draft = this._backdropDraft;
        draft.img = img;
        draft.src = src;
        draft.fileName = fileName || 'obraz.jpg';
        draft.aspect = (img.naturalWidth || 1) / (img.naturalHeight || 1);

        const width = clamp(num($('backdrop-width').value, 120), 1, 5000);
        $('backdrop-width').value = fmt(width, 1);
        if ($('backdrop-aspect').checked) {
            $('backdrop-height').value = fmt(width / draft.aspect, 1);
        }

        $('backdrop-file').textContent = draft.fileName;
        const preview = $('backdrop-preview');
        preview.src = src;
        preview.hidden = false;
        $('backdrop-preview-empty').hidden = true;
        $('backdrop-delete').disabled = !this.backdrop.mesh;
        $('backdrop-apply').textContent = this.backdrop.mesh ? 'Zastosuj zmiany' : 'Dodaj obraz';

        this.updateBackdropInfo();
    }

    onBackdropSizeInput(which) {
        const locked = $('backdrop-aspect').checked;
        const aspect = (this._backdropDraft && this._backdropDraft.aspect) || this.backdrop.aspect || 1;

        if (locked) {
            if (which === 'height') {
                const h = clamp(num($('backdrop-height').value, 90), 1, 5000);
                $('backdrop-width').value = fmt(h * aspect, 1);
            } else {
                const w = clamp(num($('backdrop-width').value, 120), 1, 5000);
                $('backdrop-height').value = fmt(w / aspect, 1);
            }
        }
        this.updateBackdropInfo();
    }

    updateBackdropInfo() {
        const info = $('backdrop-info');
        if (!info) return;

        const plane = ($('backdrop-plane') && $('backdrop-plane').value) || this.backdrop.plane;
        const basis = this.backdropBasis(plane);
        const w = clamp(num($('backdrop-width').value, this.backdrop.width), 1, 5000);
        const h = clamp(num($('backdrop-height').value, this.backdrop.height), 1, 5000);
        const draft = this._backdropDraft;
        const pixels = (draft && draft.img)
            ? { w: draft.img.naturalWidth || 1, h: draft.img.naturalHeight || 1 }
            : this.backdrop.pixels;

        let text = 'Płaszczyzna <b>' + plane.toUpperCase() + '</b> — ' + basis.edges + '. ';
        if (pixels && pixels.w) {
            const sx = w / pixels.w;
            const sy = h / pixels.h;
            const stretched = Math.abs(sx - sy) > 0.0001 * Math.max(1, Math.abs(sx));
            text += 'Obraz <b>' + pixels.w + ' × ' + pixels.h + ' px</b> · ' +
                (stretched
                    ? 'skala X ' + fmt(sx, 3) + ' mm/px · Y ' + fmt(sy, 3) + ' mm/px (rozciągnięty)'
                    : 'skala ' + fmt(sx, 3) + ' mm/px');
        } else {
            text += 'Wybierz plik JPG, aby zobaczyć skalę.';
        }
        text += '. Obraz nie trafia do sceny ani do eksportu STL.';
        info.innerHTML = text;
    }

    applyBackdropDialog() {
        const draft = this._backdropDraft;
        if (!draft || !draft.img) {
            this.toast('Najpierw wybierz plik JPG.', 'err');
            return;
        }

        const d = this.backdrop;
        const planeEl = $('backdrop-plane');
        const plane = ['xy', 'xz', 'yz'].includes(planeEl && planeEl.value) ? planeEl.value : 'xy';
        const isNew = draft.img !== d.image || draft.src !== d.src;

        d.image = draft.img;
        d.src = draft.src;
        d.fileName = draft.fileName || d.fileName || 'obraz.jpg';
        d.aspect = draft.aspect || d.aspect;
        d.pixels = { w: draft.img.naturalWidth || 1, h: draft.img.naturalHeight || 1 };
        d.plane = plane;
        d.width = clamp(num($('backdrop-width').value, 120), 1, 5000);
        d.height = clamp(num($('backdrop-height').value, 90), 1, 5000);
        d.offsetX = clamp(num($('backdrop-offset-x').value, 0), -5000, 5000);
        d.offsetY = clamp(num($('backdrop-offset-y').value, 0), -5000, 5000);
        d.opacity = clamp(num($('backdrop-opacity').value, 65), 5, 100);
        d.lockAspect = !!$('backdrop-aspect').checked;
        d.visible = true;

        const mesh = this.ensureBackdropMesh();
        if (isNew || !mesh.material.map) this.setBackdropTexture(draft.img);
        this.applyBackdropTransform();
        this.syncBackdropUI();

        const switchView = $('backdrop-switch-view').checked;
        this.closeBackdropDialog();
        if (switchView) this.setView(this.backdropViewForPlane(plane), { resetTarget: true });
        this.toast('Obraz tła umieszczony na płaszczyźnie ' + plane.toUpperCase() + '.', 'ok');
    }

    toggleBackdrop() {
        if (!this.backdrop.mesh) {
            this.toast('Najpierw wczytaj obraz tła (Widok → Obraz tła).', 'err');
            return;
        }
        this.backdrop.visible = !this.backdrop.visible;
        this.backdrop.mesh.visible = this.backdrop.visible;
        this.syncBackdropUI();
        this.invalidate();
        this.toast(this.backdrop.visible ? 'Obraz tła widoczny.' : 'Obraz tła ukryty.');
    }

    removeBackdrop(silent = false) {
        const mesh = this.backdrop.mesh;
        if (!mesh) {
            if (!silent) this.toast('Brak obrazu tła.', 'err');
            return;
        }

        if (mesh.geometry) mesh.geometry.dispose();
        if (mesh.material) {
            mesh.material.map = null;
            mesh.material.dispose();
        }
        if (this.backdrop.texture) {
            this.backdrop.texture.dispose();
            this.backdrop.texture = null;
        }
        if (this.backdropGroup) this.backdropGroup.remove(mesh);

        this.backdrop.mesh = null;
        this.backdrop.image = null;
        this.backdrop.src = null;
        this.backdrop.fileName = '';
        this.backdrop.pixels = null;
        this.syncBackdropUI();
        this.invalidate();
        if (!silent) this.toast('Obraz tła usunięty.', 'ok');
    }

    /* ------------------------------------------------------------
       POWIADOMIENIA / PLIKI
       ------------------------------------------------------------ */
    toast(message, type = 'info') {
        const host = $('toasts');
        if (!host) return;
        const el = document.createElement('div');
        el.className = 'toast ' + (type === 'ok' ? 'ok' : type === 'err' ? 'err' : '');
        el.textContent = message;
        host.appendChild(el);
        setTimeout(() => {
            el.classList.add('out');
            setTimeout(() => el.remove(), 260);
        }, 2900);
    }

    downloadBlob(blob, filename) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2500);
    }

    /* ------------------------------------------------------------
       TWORZENIE OBIEKTÓW
       ------------------------------------------------------------ */
    createPrimitive(type, opts = {}) {
        const params = Object.assign({}, opts.params || {});
        const userData = { kind: type, params };

        let geometry;
        try {
            geometry = this.buildGeometry(type, params, userData);
        } catch (err) {
            console.error(err);
            this.toast('Nie udało się utworzyć bryły.', 'err');
            return null;
        }
        if (!geometry) return null;

        const mesh = this.createMeshObject(geometry, userData);
        this.placeOnBed(mesh);
        this.selectObject(mesh, { silent: true });
        this.refreshAll();

        if (!opts.silent) {
            this.commit();
            this.toast('Dodano: ' + (KIND_LABELS[type] || 'obiekt'), 'ok');
        }
        return mesh;
    }

    createFromPolyline() {
        const draft = this.profileDraft;
        const pts = this.normalizeProfilePoints(draft && draft.points);
        if (pts.length < 3) {
            this.toast('Dodaj co najmniej 3 punkty profilu.', 'err');
            return;
        }
        if (!draft.closed) {
            this.toast('Najpierw zamknij profil przyciskiem „Zamknij profil”.', 'err');
            return;
        }

        const h = clamp(num($('poly-h').value, 8), 0.1, 2000);
        const plane = (draft && draft.plane) || 'xy';
        const userData = {
            kind: 'poly',
            plane,
            params: { h, plane },
            points: pts.map((p) => ({
                x: parseFloat(p.x.toFixed(3)),
                y: parseFloat(p.y.toFixed(3)),
                smooth: !!p.smooth
            })),
            closed: true
        };

        let geometry;
        try {
            geometry = this.buildGeometry('poly', userData.params, userData);
        } catch (err) {
            console.error(err);
            this.toast('Nie udało się zbudować profilu — sprawdź punkty.', 'err');
            return;
        }
        if (!geometry) {
            this.toast('Nie udało się zbudować profilu.', 'err');
            return;
        }

        const mesh = this.createMeshObject(geometry, userData);
        // Profil zostaje dokładnie tam, gdzie został narysowany na siatce.
        // Dla płaszczyzny XY i tak leży na stole; pionowe szkice można później
        // opuścić przyciskiem „Upuść”.
        this.selectObject(mesh, { silent: true });
        this.setProfileDrawing(false, { silent: true });
        this.refreshAll();
        this.commit();
        this.toast('Wyciągnięto profil z ' + pts.length + ' punktów na płaszczyźnie ' +
            plane.toUpperCase() + ' (grubość ' + fmt(h, 1) + ' mm).', 'ok');
    }

    createFromRevolve() {
        const draft = this.profileDraft;
        const pts = this.normalizeProfilePoints(draft && draft.points);
        if (pts.length < 3) {
            this.toast('Dodaj co najmniej 3 punkty profilu.', 'err');
            return;
        }
        if (!draft.closed) {
            this.toast('Najpierw zamknij profil przyciskiem „Zamknij profil”.', 'err');
            return;
        }

        const plane = draft.plane || 'xy';
        const info = this.profilePlaneInfo(plane);
        const axisRole = this.revolveAxisRole(this.revolveAxis, plane);
        const axis = this.revolveAxisGlobal(this.revolveAxis, plane);
        const axisName = axis.toUpperCase();
        const angle = clamp(num($('revolve-angle') && $('revolve-angle').value, 360), 1, 360);

        const samples = this.sampleProfileContour(pts, true, 16);
        const radii = samples.map((s) => this.revolveRadiusOf(s, axisRole));
        const minR = Math.min(...radii);
        const maxR = Math.max(...radii);
        if (maxR - minR < 1e-4 || Math.max(Math.abs(minR), Math.abs(maxR)) < 0.05) {
            this.toast('Profil leży na osi ' + axisName + ' — narysuj go obok osi obrotu.', 'err');
            return;
        }
        if (minR < -1e-4 && maxR > 1e-4) {
            this.toast('Profil przecina oś ' + axisName +
                ' — narysuj go po jednej stronie osi obrotu.', 'err');
            return;
        }

        const seg = angle >= 359.999
            ? 64
            : Math.max(10, Math.round(64 * angle / 360));
        const userData = {
            kind: 'revolve',
            plane,
            axis,
            angle,
            params: { angle, seg, axis, plane },
            points: pts.map((p) => ({
                x: parseFloat(p.x.toFixed(3)),
                y: parseFloat(p.y.toFixed(3)),
                smooth: !!p.smooth
            })),
            closed: true
        };

        let geometry;
        try {
            geometry = this.buildGeometry('revolve', userData.params, userData);
        } catch (err) {
            console.error(err);
            this.toast('Nie udało się zbudować bryły obrotowej — sprawdź profil i oś.', 'err');
            return;
        }
        if (!geometry) {
            this.toast('Nie udało się zbudować bryły obrotowej.', 'err');
            return;
        }

        const mesh = this.createMeshObject(geometry, userData);
        this.selectObject(mesh, { silent: true });
        this.setProfileDrawing(false, { silent: true });
        this.refreshAll();
        this.commit();
        this.toast('Bryła obrotowa: profil ' + info.label + ', ' + fmt(angle, 0) +
            '° wokół osi ' + axisName + ' (' + seg + ' segmentów).', 'ok');
    }

    /* ------------------------------------------------------------
       EDYTOR PROFILU 2D — PUNKTY, ZAOKRĄGLENIA, ZAMYKANIE
       ------------------------------------------------------------ */
    defaultProfilePoints() {
        return [
            { x: 0, y: 0, smooth: false },
            { x: 40, y: 0, smooth: false },
            { x: 40, y: 12, smooth: false },
            { x: 12, y: 12, smooth: false },
            { x: 12, y: 32, smooth: false },
            { x: 0, y: 32, smooth: false }
        ];
    }

    normalizeProfilePoints(raw) {
        if (!Array.isArray(raw)) return [];
        const out = [];
        raw.forEach((pt) => {
            let x, y, smooth = false;
            if (Array.isArray(pt)) {
                x = Number(pt[0]);
                y = Number(pt[1]);
                smooth = !!pt[2];
            } else if (pt && typeof pt === 'object') {
                x = Number(pt.x);
                y = Number(pt.y);
                smooth = !!pt.smooth;
            } else {
                return;
            }
            if (Number.isFinite(x) && Number.isFinite(y)) out.push({ x, y, smooth });
        });
        return out;
    }

    profilePointWord(n) {
        if (n === 1) return 'punkt';
        const d = n % 10;
        const h = n % 100;
        if (d >= 2 && d <= 4 && (h < 12 || h > 14)) return 'punkty';
        return 'punktów';
    }

    profileSnapStep() {
        return this.snapEnabled ? Math.max(0.05, num(this.snapSize, 1)) : 0.1;
    }

    profileSnapValue(v, step) {
        return Math.round(v / step) * step;
    }

    initProfileEditor() {
        if (this._profileInit) return;
        this._profileInit = true;

        if (!this.profileDraft) {
            this.profileDraft = { points: [], closed: false, selected: -1, plane: 'xy' };
        }
        if (!this.profileDraft.plane) this.profileDraft.plane = 'xy';

        this.initProfilePreview();

        const bind = (id, fn) => {
            const el = $(id);
            if (el) el.addEventListener('click', fn);
        };
        bind('btn-profile-draw', () => this.setProfileDrawing());
        bind('btn-profile-fit', () => this.fitProfileView());
        bind('btn-profile-clear', () => this.clearProfile());
        bind('btn-profile-close', () => this.toggleProfileClosed());
        bind('btn-profile-del', () => this.deleteProfilePoint());
        bind('btn-create-revolve', () => this.createFromRevolve());

        document.querySelectorAll('[data-profile-mode]').forEach((btn) => {
            btn.addEventListener('click', () => {
                this.setProfilePointSmooth(btn.dataset.profileMode === 'smooth');
            });
        });

        document.querySelectorAll('[data-revolve-axis]').forEach((btn) => {
            btn.addEventListener('click', () => this.setRevolveAxis(btn.dataset.revolveAxis));
        });
        this.setRevolveAxis(this.revolveAxis);

        const angleInput = $('revolve-angle');
        if (angleInput) {
            angleInput.addEventListener('change', () => {
                angleInput.value = fmt(clamp(num(angleInput.value, 360), 1, 360), 0);
            });
        }

        const applyCoord = () => {
            const d = this.profileDraft;
            const pt = d.points[d.selected];
            if (!pt) return;
            const step = this.profileSnapStep();
            pt.x = this.profileSnapValue(num($('profile-x').value, pt.x), step);
            pt.y = this.profileSnapValue(num($('profile-y').value, pt.y), step);
            this.syncProfilePanel();
            this.updateProfilePreview();
        };
        if ($('profile-x')) $('profile-x').addEventListener('change', applyCoord);
        if ($('profile-y')) $('profile-y').addEventListener('change', applyCoord);

        this.syncProfilePanel();
        this.updateProfilePreview();
        this.updateProfileHud();
    }

    initProfilePreview() {
        if (this._profilePreview) return;

        const group = new THREE.Group();
        group.name = '__profilepreview';
        group.visible = false;
        this._profilePreview = group;

        const lineMat = new THREE.LineBasicMaterial({
            color: 0xffb15c, transparent: true, opacity: 0.95,
            depthTest: false, depthWrite: false, toneMapped: false
        });
        const line = new THREE.Line(new THREE.BufferGeometry(), lineMat);
        line.frustumCulled = false;
        line.renderOrder = 12;
        group.add(line);
        this._profileLine = line;

        const hoverMat = new THREE.LineDashedMaterial({
            color: 0xffd49a, dashSize: 3, gapSize: 2.5,
            transparent: true, opacity: 0.58,
            depthTest: false, depthWrite: false, toneMapped: false
        });
        const hover = new THREE.Line(new THREE.BufferGeometry(), hoverMat);
        hover.frustumCulled = false;
        hover.renderOrder = 12;
        hover.visible = false;
        group.add(hover);
        this._profileHoverLine = hover;

        const axisMat = new THREE.LineDashedMaterial({
            color: 0x62e4ff, dashSize: 8, gapSize: 4,
            transparent: true, opacity: 0.85,
            depthTest: false, depthWrite: false, toneMapped: false
        });
        const axisLine = new THREE.Line(new THREE.BufferGeometry(), axisMat);
        axisLine.name = 'profile-axis-line';
        axisLine.frustumCulled = false;
        axisLine.renderOrder = 11;
        axisLine.visible = false;
        group.add(axisLine);
        this._profileAxisLine = axisLine;

        const handleMat = new THREE.PointsMaterial({
            size: 10, sizeAttenuation: false, vertexColors: true,
            map: this.makeProfilePointTexture(false),
            transparent: true, alphaTest: 0.35,
            depthTest: false, depthWrite: false, toneMapped: false
        });
        const handles = new THREE.Points(new THREE.BufferGeometry(), handleMat);
        handles.frustumCulled = false;
        handles.renderOrder = 13;
        group.add(handles);
        this._profileHandles = handles;

        const selMat = new THREE.PointsMaterial({
            size: 19, sizeAttenuation: false, color: 0xffffff,
            map: this.makeProfilePointTexture(true),
            transparent: true, alphaTest: 0.25,
            depthTest: false, depthWrite: false, toneMapped: false
        });
        const selected = new THREE.Points(new THREE.BufferGeometry(), selMat);
        selected.geometry.setAttribute('position',
            new THREE.Float32BufferAttribute([0, 0, 0], 3));
        selected.frustumCulled = false;
        selected.renderOrder = 14;
        selected.visible = false;
        group.add(selected);
        this._profileSelected = selected;

        this.scene.add(group);
    }

    makeProfilePointTexture(ring) {
        const c = document.createElement('canvas');
        c.width = c.height = 64;
        const ctx = c.getContext('2d');
        if (!ctx) return null;
        ctx.clearRect(0, 0, 64, 64);
        if (ring) {
            ctx.lineWidth = 7;
            ctx.strokeStyle = '#ffffff';
            ctx.beginPath();
            ctx.arc(32, 32, 23, 0, Math.PI * 2);
            ctx.stroke();
        } else {
            ctx.beginPath();
            ctx.arc(32, 32, 23, 0, Math.PI * 2);
            ctx.fillStyle = '#111417';
            ctx.fill();
            ctx.beginPath();
            ctx.arc(32, 32, 18, 0, Math.PI * 2);
            ctx.fillStyle = '#ffffff';
            ctx.fill();
        }
        const tex = new THREE.CanvasTexture(c);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.needsUpdate = true;
        return tex;
    }

    profilePlaneInfo(plane) {
        const info = {
            xy: { label: 'XY', u: 'X', v: 'Y', normal: 'Z' },
            xz: { label: 'XZ', u: 'X', v: 'Z', normal: 'Y' },
            yz: { label: 'YZ', u: 'Y', v: 'Z', normal: 'X' }
        }[plane];
        return info || { label: 'XY', u: 'X', v: 'Y', normal: 'Z' };
    }

    // Oś obrotu: 'u' i 'v' leżą w płaszczyźnie szkicu, 'n' to jej normalna.
    // Dla 'n' profil jest interpretowany jak szkic lathe: x = promień, y = wysokość.
    // Oś obrotu zapisujemy globalnie: 'x', 'y' albo 'z'. W starszych
    // projektach używano 'u'/'v'/'n' (osie szkicu) — mapujemy je na litery.
    revolveAxisGlobal(axis, plane) {
        const info = this.profilePlaneInfo(plane || (this.profileDraft && this.profileDraft.plane) || 'xy');
        if (axis === 'u') return info.u.toLowerCase();
        if (axis === 'v') return info.v.toLowerCase();
        if (axis === 'n') return info.normal.toLowerCase();
        const a = String(axis == null ? '' : axis).toLowerCase();
        if (a === 'x' || a === 'y' || a === 'z') return a;
        return info.u.toLowerCase();
    }

    // Rola osi względem szkicu: 'u' i 'v' leżą w płaszczyźnie, 'n' to normalna.
    revolveAxisRole(axis, plane) {
        const info = this.profilePlaneInfo(plane || (this.profileDraft && this.profileDraft.plane) || 'xy');
        const global = this.revolveAxisGlobal(axis, plane);
        if (global === info.normal.toLowerCase()) return 'n';
        if (global === info.v.toLowerCase()) return 'v';
        return 'u';
    }

    revolveRadiusOf(point, role) {
        return role === 'v' || role === 'n' ? point.x : point.y;
    }

    profilePlaneBasis(plane) {        const u = new THREE.Vector3(1, 0, 0);
        const v = new THREE.Vector3(0, 1, 0);
        if (plane === 'xz') {
            v.set(0, 0, 1);
        } else if (plane === 'yz') {
            u.set(0, 1, 0);
            v.set(0, 0, 1);
        }
        const n = new THREE.Vector3().crossVectors(u, v);
        return { u, v, n };
    }

    profileUVToWorld(u, v, plane) {
        const d = this.profileDraft;
        const b = this.profilePlaneBasis(plane || (d && d.plane) || 'xy');
        return new THREE.Vector3()
            .addScaledVector(b.u, Number(u) || 0)
            .addScaledVector(b.v, Number(v) || 0);
    }

    profilePointFromEvent(e, opts = {}) {
        const rect = this.renderer.domElement.getBoundingClientRect();
        if (!rect.width || !rect.height) return null;
        this.mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        this.mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        this.raycaster.setFromCamera(this.mouse, this.activeCamera);
        const d = this.profileDraft;
        const b = this.profilePlaneBasis((d && d.plane) || 'xy');
        const plane = new THREE.Plane(b.n, 0);
        const hit = new THREE.Vector3();
        if (!this.raycaster.ray.intersectPlane(plane, hit)) return null;
        if (hit.distanceTo(this.activeCamera.position) > 12000) return null;
        const step = opts.raw ? 0 : this.profileSnapStep();
        const u = opts.raw ? hit.dot(b.u) : this.profileSnapValue(hit.dot(b.u), step);
        const v = opts.raw ? hit.dot(b.v) : this.profileSnapValue(hit.dot(b.v), step);
        return { x: u, y: v, world: hit };
    }

    pickProfilePoint(e, radius = 12) {
        const d = this.profileDraft;
        if (!this.profileDrawMode || !d || !d.points.length) return -1;
        const rect = this.renderer.domElement.getBoundingClientRect();
        if (!rect.width || !rect.height) return -1;
        const px = e.clientX - rect.left;
        const py = e.clientY - rect.top;
        const cam = this.activeCamera;
        if (!cam) return -1;
        const v = new THREE.Vector3();
        let best = -1;
        let bestD = radius;
        d.points.forEach((pt, i) => {
            v.copy(this.profileUVToWorld(pt.x, pt.y, d.plane)).project(cam);
            if (v.z < -1 || v.z > 1) return;
            const sx = (v.x * 0.5 + 0.5) * rect.width;
            const sy = (-v.y * 0.5 + 0.5) * rect.height;
            const dist = Math.hypot(sx - px, sy - py);
            if (dist <= bestD) {
                bestD = dist;
                best = i;
            }
        });
        return best;
    }

    setProfileDrawing(force, opts = {}) {
        const next = force == null ? !this.profileDrawMode : !!force;
        if (next === this.profileDrawMode) {
            this.syncProfilePanel();
            this.updateProfileHud();
            return;
        }
        this.profileDrawMode = next;

        if (next) {
            if (this.tool === 'ruler') this.setTool('select');
            this.setTab('create');
            if (this.gridGroup && !this.gridGroup.visible) {
                this.gridGroup.visible = true;
                this.syncVpTools();
                this.updateViewportLabel();
            }
            if (!this.profileDraft.points.length) {
                const cfg = VIEWS[this.view] || VIEWS.persp;
                this.profileDraft.plane = cfg.plane || 'xy';
            }
            this.profileDraft.selected = -1;
            this.vertexEditEnabled = false;
            this.refreshVertexHandles();
            this.selectObject(null);
            if (this.transform) this.transform.detach();
            this.renderer.domElement.style.cursor = 'crosshair';
            const info = this.profilePlaneInfo(this.profileDraft.plane);
            if (this.profileDraft.closed) {
                this.toast('Profil zamknięty — możesz przesuwać punkty. Otwórz go, aby dodać nowe.', 'info');
            } else {
                this.toast('Rysowanie profilu na płaszczyźnie ' + info.label +
                    ' — klikaj na siatce, aby dodawać punkty.', 'ok');
            }
        } else {
            this.renderer.domElement.style.cursor = '';
            this._profileDrag = null;
            this._profileHover = null;
            this.profileDraft.selected = -1;
            if (!opts.silent) this.toast('Zakończono rysowanie profilu.', 'info');
        }

        this.syncProfilePanel();
        this.updateProfilePreview();
        this.updateProfileHud();
        this.invalidate();
    }

    onProfilePointerDown(e) {
        if (!this.profileDrawMode || e.button !== 0 || e.shiftKey) return false;

        const hit = this.pickProfilePoint(e);
        if (hit >= 0) {
            this.profileDraft.selected = hit;
            this._lastProfileClick = null;
            this._profileDrag = {
                index: hit,
                startX: e.clientX,
                startY: e.clientY,
                moved: false,
                pointerId: e.pointerId
            };
            this._profileDragMove = (ev) => this.onProfileDragMove(ev);
            this._profileDragEnd = (ev) => this.onProfileDragEnd(ev);
            window.addEventListener('pointermove', this._profileDragMove);
            window.addEventListener('pointerup', this._profileDragEnd);
            window.addEventListener('pointercancel', this._profileDragEnd);
            this.renderer.domElement.style.cursor = 'grabbing';
            this.syncProfilePanel();
            this.updateProfilePreview();
            e.preventDefault();
            e.stopPropagation();
            return true;
        }

        if (this.profileDraft.closed) {
            this.toast('Profil jest zamknięty — otwórz go, aby dodać punkt.', 'err');
            e.preventDefault();
            e.stopPropagation();
            return true;
        }

        const uv = this.profilePointFromEvent(e);
        if (!uv) {
            e.preventDefault();
            e.stopPropagation();
            return true;
        }

        // Dwuklik na pustej siatce nie powinien tworzyć dwóch punktów.
        const now = performance.now();
        const last = this._lastProfileClick;
        if (last && now - last.time < 340 &&
            Math.hypot(e.clientX - last.x, e.clientY - last.y) < 6) {
            this._lastProfileClick = null;
            e.preventDefault();
            e.stopPropagation();
            return true;
        }
        this._lastProfileClick = { time: now, x: e.clientX, y: e.clientY };

        this.profileDraft.points.push({ x: uv.x, y: uv.y, smooth: false });
        this.profileDraft.selected = this.profileDraft.points.length - 1;
        this._profileHover = uv;
        this.syncProfilePanel();
        this.updateProfilePreview();
        e.preventDefault();
        e.stopPropagation();
        return true;
    }

    onProfileDragMove(e) {
        const drag = this._profileDrag;
        if (!drag || e.pointerId !== drag.pointerId) return;
        if (!drag.moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < 3) return;
        drag.moved = true;
        const uv = this.profilePointFromEvent(e);
        if (!uv) return;
        const pt = this.profileDraft.points[drag.index];
        if (!pt) return;
        pt.x = uv.x;
        pt.y = uv.y;
        this._profileHover = null;
        this.syncProfilePanel();
        this.updateProfilePreview();
        e.preventDefault();
        e.stopPropagation();
    }

    onProfileDragEnd(e) {
        const drag = this._profileDrag;
        if (!drag) return;
        if (e && e.pointerId !== drag.pointerId) return;
        window.removeEventListener('pointermove', this._profileDragMove);
        window.removeEventListener('pointerup', this._profileDragEnd);
        window.removeEventListener('pointercancel', this._profileDragEnd);
        this._profileDrag = null;
        this._profileDragMove = null;
        this._profileDragEnd = null;
        if (this.profileDrawMode) this.renderer.domElement.style.cursor = 'crosshair';
        this.syncProfilePanel();
        this.updateProfilePreview();
    }

    onPointerMove(e) {
        if (this.tool === 'ruler') return;
        if (!this.profileDrawMode || this.vertexEditEnabled) return;
        if (this._profileDrag) return;

        const uv = this.profilePointFromEvent(e);
        this._profileHover = uv;
        this.renderer.domElement.style.cursor = this.pickProfilePoint(e) >= 0 ? 'grab' : 'crosshair';

        const info = this.profilePlaneInfo(this.profileDraft.plane);
        const text = uv
            ? info.u + ' ' + fmt(uv.x, 1) + ' · ' + info.v + ' ' + fmt(uv.y, 1) + ' mm'
            : info.u + ' — · ' + info.v + ' —';
        const coords = $('profile-draw-coords');
        if (coords) coords.textContent = text;
        const cursor = $('profile-cursor');
        if (cursor) cursor.textContent = text;
        this.updateProfileHoverLine();
    }

    updateProfilePreview() {
        const group = this._profilePreview;
        if (!group) return;
        const d = this.profileDraft;
        const pts = (d && d.points) || [];
        const show = pts.length > 0 && (this.profileDrawMode || this.activeTab === 'create');
        group.visible = show;
        if (!show) {
            if (this._profileHoverLine) this._profileHoverLine.visible = false;
            if (this._profileAxisLine) this._profileAxisLine.visible = false;
            return;
        }

        const uvPts = this.sampleProfileContour(pts, d.closed, 12);
        if (d.closed && uvPts.length) uvPts.push({ x: uvPts[0].x, y: uvPts[0].y });

        const world = uvPts.map((p) => this.profileUVToWorld(p.x, p.y, d.plane));
        const lineGeo = new THREE.BufferGeometry().setFromPoints(world);
        this._profileLine.geometry.dispose();
        this._profileLine.geometry = lineGeo;
        this._profileLine.material.opacity = this.profileDrawMode ? 0.98 : 0.62;
        this._profileLine.visible = world.length > 0;

        const positions = [];
        const colors = [];
        const blue = new THREE.Color(0x6fc3ea);
        const orange = new THREE.Color(0xffb15c);
        pts.forEach((pt) => {
            const w = this.profileUVToWorld(pt.x, pt.y, d.plane);
            positions.push(w.x, w.y, w.z);
            const c = pt.smooth ? blue : orange;
            colors.push(c.r, c.g, c.b);
        });
        const hg = new THREE.BufferGeometry();
        hg.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
        hg.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
        this._profileHandles.geometry.dispose();
        this._profileHandles.geometry = hg;
        this._profileHandles.visible = this.profileDrawMode;

        const sel = d.selected;
        if (this.profileDrawMode && sel >= 0 && sel < pts.length) {
            this._profileSelected.position.copy(this.profileUVToWorld(pts[sel].x, pts[sel].y, d.plane));
            this._profileSelected.visible = true;
        } else {
            this._profileSelected.visible = false;
        }

        this.updateProfileAxisLine();
        this.updateProfileHoverLine();
        this.invalidate();
    }

    updateProfileAxisLine() {
        const line = this._profileAxisLine;
        const d = this.profileDraft;
        if (!line || !d) return;
        const pts = (d && d.points) || [];
        if (!this.profileDrawMode || !pts.length) {
            line.visible = false;
            return;
        }

        const role = this.revolveAxisRole(this.revolveAxis, d.plane);
        let extent = 40;
        pts.forEach((pt) => {
            extent = Math.max(extent, Math.abs(pt.x) + 20, Math.abs(pt.y) + 20);
        });
        const b = this.profilePlaneBasis(d.plane || 'xy');
        // 'u' — oś wzdłuż pierwszej osi szkicu; 'v' — wzdłuż drugiej.
        // 'n' — oś jest prostopadła do szkicu, więc prowadzimy kreskę
        // wzdłuż drugiej osi przy promieniu 0 (tam profil dotyka osi).
        const dir = role === 'u' ? b.u : b.v;
        const a = dir.clone().multiplyScalar(-extent);
        const c = dir.clone().multiplyScalar(extent);
        this.setDashedLineEndpoints(line, a, c);
        line.visible = true;
        this.invalidate();
    }

    // Aktualizuje końce linii przerywanej w miejscu (bez alokowania geometrii).
    setDashedLineEndpoints(line, a, b) {
        let attr = line.geometry.getAttribute('position');
        if (!attr || attr.count !== 2) {
            line.geometry.dispose();
            line.geometry = new THREE.BufferGeometry();
            attr = new THREE.BufferAttribute(new Float32Array(6), 3);
            line.geometry.setAttribute('position', attr);
        }
        attr.setXYZ(0, a.x, a.y, a.z);
        attr.setXYZ(1, b.x, b.y, b.z);
        attr.needsUpdate = true;
        line.computeLineDistances();
    }

    setRevolveAxis(axis) {
        const plane = (this.profileDraft && this.profileDraft.plane) || 'xy';
        this.revolveAxis = this.revolveAxisGlobal(axis, plane);
        const role = this.revolveAxisRole(this.revolveAxis, plane);
        document.querySelectorAll('[data-revolve-axis]').forEach((btn) => {
            const btnRole = this.revolveAxisRole(btn.dataset.revolveAxis, plane);
            btn.classList.toggle('active', btnRole === role);
        });
        this.updateProfileAxisLine();
        this.updateRevolveHint();
    }

    updateProfileHoverLine() {
        const line = this._profileHoverLine;
        const d = this.profileDraft;
        if (!line || !d) return;
        const hover = this._profileHover;
        if (!this.profileDrawMode || !hover || d.closed || !d.points.length) {
            line.visible = false;
            return;
        }
        const last = d.points[d.points.length - 1];
        const a = this.profileUVToWorld(last.x, last.y, d.plane);
        const b = this.profileUVToWorld(hover.x, hover.y, d.plane);
        this.setDashedLineEndpoints(line, a, b);
        line.visible = true;
        this.invalidate();
    }

    updateProfileHud() {
        const hud = $('profile-draw-hud');
        if (hud) hud.classList.toggle('visible', !!this.profileDrawMode);

        const drawBtn = $('btn-profile-draw');
        if (drawBtn) {
            drawBtn.classList.toggle('green', !!this.profileDrawMode);
            drawBtn.classList.toggle('accent', !this.profileDrawMode);
            const label = $('btn-profile-draw-label');
            if (label) label.textContent = this.profileDrawMode ? 'Zakończ rysowanie' : 'Rysuj na siatce';
        }
        const vpDraw = $('vp-draw');
        if (vpDraw) vpDraw.classList.toggle('active', !!this.profileDrawMode);

        this.updateProfilePlaneLabels();
    }

    updateProfilePlaneLabels() {
        const d = this.profileDraft;
        if (!d) return;
        const info = this.profilePlaneInfo(d.plane);
        const label = $('profile-plane-label');
        if (label) label.textContent = info.label;
        document.querySelectorAll('[data-profile-axis="u"]').forEach((el) => { el.textContent = info.u; });
        document.querySelectorAll('[data-profile-axis="v"]').forEach((el) => { el.textContent = info.v; });
        const hudPlane = $('profile-draw-plane');
        if (hudPlane) hudPlane.textContent = info.label;

        const note = $('profile-plane-note');
        const viewPlane = (VIEWS[this.view] || VIEWS.persp).plane || 'xy';
        if (note) {
            const same = viewPlane === d.plane;
            note.textContent = same ? 'zgodna z widokiem' : 'szkic poza bieżącą siatką';
            note.classList.toggle('warn', !same);
        }

        document.querySelectorAll('[data-revolve-axis-label="u"]').forEach((el) => { el.textContent = 'Oś ' + info.u; });
        document.querySelectorAll('[data-revolve-axis-label="v"]').forEach((el) => { el.textContent = 'Oś ' + info.v; });
        document.querySelectorAll('[data-revolve-axis-label="n"]').forEach((el) => { el.textContent = 'Oś ' + info.normal; });
        const currentAxisRole = this.revolveAxisRole(this.revolveAxis, d.plane);
        document.querySelectorAll('[data-revolve-axis]').forEach((btn) => {
            const role = this.revolveAxisRole(btn.dataset.revolveAxis, d.plane);
            const ax = role === 'n' ? info.normal : (role === 'v' ? info.v : info.u);
            btn.classList.toggle('active', role === currentAxisRole);
            btn.title = role === 'n'
                ? 'Obrót wokół osi ' + ax + ' prostopadłej do szkicu · ' +
                    info.u + ' = promień, ' + info.v + ' = wysokość'
                : 'Obrót profilu wokół osi ' + ax + ' płaszczyzny ' + info.label;
        });
        this.updateRevolveHint();

        if (!this.profileDrawMode) {
            const text = info.u + ' — · ' + info.v + ' —';
            const cursor = $('profile-cursor');
            if (cursor) cursor.textContent = text;
        }
    }

    updateRevolveHint() {
        const hint = $('revolve-hint');
        const d = this.profileDraft;
        if (!hint || !d) return;

        const info = this.profilePlaneInfo(d.plane);
        const role = this.revolveAxisRole(this.revolveAxis, d.plane);
        const axisName = role === 'n' ? info.normal : (role === 'v' ? info.v : info.u);
        const pts = d.points || [];
        const normalNote = role === 'n'
            ? ' · oś prostopadła do szkicu: ' + info.u + ' = promień, ' + info.v + ' = wysokość'
            : '';

        let text = role === 'n'
            ? 'Oś ' + info.normal + ' jest prostopadła do szkicu' + normalNote +
                ' · profil po jednej stronie osi.'
            : 'Obrót wokół osi ' + info.u + ', ' + info.v + ' lub ' + info.normal +
                ' · profil po jednej stronie osi · 360° to pełny obrót.';
        let warn = false;

        if (pts.length >= 2) {
            const radii = pts.map((p) => this.revolveRadiusOf(p, role));
            const minR = Math.min(...radii);
            const maxR = Math.max(...radii);
            if (minR < -1e-4 && maxR > 1e-4) {
                text = 'Profil przecina oś ' + axisName +
                    ' — wybierz inną oś lub przesuń punkty na jedną stronę.';
                warn = true;
            } else if (maxR - minR < 1e-4) {
                text = 'Profil leży na osi ' + axisName + ' — przesuń go w bok od osi obrotu.';
                warn = true;
            } else {
                text = 'Gotowe do obrotu wokół osi ' + axisName + normalNote +
                    ' · 360° to pełny obrót.';
            }
        }

        hint.textContent = text;
        hint.classList.toggle('warn', warn);
    }

    fitProfileView() {
        const d = this.profileDraft;
        const pts = (d && d.points) || [];
        if (!pts.length) {
            this.toast('Profil jest pusty — dodaj punkty na siatce.', 'err');
            return;
        }

        const h = clamp(num($('poly-h') && $('poly-h').value, 8), 0.1, 2000);
        const b = this.profilePlaneBasis(d.plane);
        const box = new THREE.Box3();
        pts.forEach((p) => {
            const w = this.profileUVToWorld(p.x, p.y, d.plane);
            box.expandByPoint(w);
            box.expandByPoint(w.clone().addScaledVector(b.n, h));
        });

        const center = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3());
        const maxDim = Math.max(size.x, size.y, size.z, 8);
        const cfg = VIEWS[this.view] || VIEWS.persp;
        const dir = new THREE.Vector3(cfg.dir[0], cfg.dir[1], cfg.dir[2]).normalize();

        this.orbit.target.copy(center);
        if (cfg.ortho) {
            this.activeCamera.position.copy(center).addScaledVector(dir, maxDim * 3 + 160);
            this.activeCamera.zoom = clamp((ORTHO_HEIGHT * 0.48) / (maxDim * 1.55), 0.05, 30);
            this.activeCamera.updateProjectionMatrix();
        } else {
            const dist = (maxDim / 2) / Math.tan(rad(this.activeCamera.fov / 2)) * 1.75;
            this.activeCamera.position.copy(center).addScaledVector(dir, Math.max(dist, maxDim * 1.6));
        }
        this.orbit.update();
        this.updateProfilePreview();
    }

    profileContour(rawPoints, closed) {
        const pts = this.normalizeProfilePoints(rawPoints);
        const n = pts.length;
        if (n < 2) return null;

        const corners = pts.map((p, i) => {
            const hasPrev = closed || i > 0;
            const hasNext = closed || i < n - 1;
            const sharp = { p, smooth: false, entry: { x: p.x, y: p.y }, exit: { x: p.x, y: p.y } };
            if (!p.smooth || !hasPrev || !hasNext) return sharp;

            const prev = pts[(i - 1 + n) % n];
            const next = pts[(i + 1) % n];
            const dp = Math.hypot(prev.x - p.x, prev.y - p.y);
            const dn = Math.hypot(next.x - p.x, next.y - p.y);
            if (dp < 1e-6 || dn < 1e-6) return sharp;

            const d = Math.min(dp, dn) * 0.45;
            return {
                p,
                smooth: true,
                entry: {
                    x: p.x + ((prev.x - p.x) / dp) * d,
                    y: p.y + ((prev.y - p.y) / dp) * d
                },
                exit: {
                    x: p.x + ((next.x - p.x) / dn) * d,
                    y: p.y + ((next.y - p.y) / dn) * d
                }
            };
        });

        const start = closed ? corners[n - 1].exit : corners[0].p;
        const segs = [];
        const first = closed ? 0 : 1;
        for (let i = first; i < n; i++) {
            const c = corners[i];
            segs.push({ type: 'line', x: c.entry.x, y: c.entry.y });
            if (c.smooth) {
                segs.push({ type: 'quad', cx: c.p.x, cy: c.p.y, x: c.exit.x, y: c.exit.y });
            }
        }

        return { start, segs, closed: !!closed };
    }

    sampleProfileContour(rawPoints, closed, steps = 16) {
        const contour = this.profileContour(rawPoints, closed);
        if (!contour) return [];
        const stepCount = clamp(Math.round(num(steps, 16)), 2, 64);

        const out = [{ x: contour.start.x, y: contour.start.y }];
        let cx = contour.start.x;
        let cy = contour.start.y;
        contour.segs.forEach((seg) => {
            if (seg.type === 'line') {
                out.push({ x: seg.x, y: seg.y });
            } else {
                for (let i = 1; i <= stepCount; i++) {
                    const t = i / stepCount;
                    const mt = 1 - t;
                    out.push({
                        x: mt * mt * cx + 2 * mt * t * seg.cx + t * t * seg.x,
                        y: mt * mt * cy + 2 * mt * t * seg.cy + t * t * seg.y
                    });
                }
            }
            cx = seg.x;
            cy = seg.y;
        });

        const cleaned = [];
        out.forEach((p) => {
            const last = cleaned[cleaned.length - 1];
            if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 1e-6) cleaned.push(p);
        });
        if (closed && cleaned.length > 2) {
            const a = cleaned[0];
            const b = cleaned[cleaned.length - 1];
            if (Math.hypot(a.x - b.x, a.y - b.y) < 1e-6) cleaned.pop();
        }
        return cleaned;
    }

    profileShapeFrom(rawPoints, closed) {
        const contour = this.profileContour(rawPoints, closed);
        if (!contour) return null;
        const shape = new THREE.Shape();
        shape.moveTo(contour.start.x, contour.start.y);
        contour.segs.forEach((seg) => {
            if (seg.type === 'line') shape.lineTo(seg.x, seg.y);
            else shape.quadraticCurveTo(seg.cx, seg.cy, seg.x, seg.y);
        });
        if (closed) shape.closePath();
        return shape;
    }

    focusProfileEditor() {
        this.setTab('create');
        const btn = $('btn-profile-draw');
        const tab = $('tab-create');
        if (!btn || !tab) return;
        const roll = btn.closest('.rollout');
        if (roll) {
            tab.scrollTop = Math.max(0, roll.offsetTop - 8);
            roll.classList.remove('flash');
            void roll.offsetWidth;
            roll.classList.add('flash');
            setTimeout(() => roll.classList.remove('flash'), 1100);
        }
        this.setProfileDrawing(true);
    }

    syncProfilePanel() {
        const d = this.profileDraft;
        if (!d) return;

        const n = d.points.length;
        const sel = d.selected;
        const count = $('profile-count');
        if (count) count.textContent = n + ' ' + this.profilePointWord(n);

        const selBox = $('profile-selection');
        const hasSel = sel >= 0 && sel < n;
        if (selBox) selBox.hidden = !hasSel;

        if (hasSel) {
            const pt = d.points[sel];
            const name = $('profile-selname');
            if (name) name.textContent = 'Punkt ' + (sel + 1);
            document.querySelectorAll('[data-profile-mode]').forEach((btn) => {
                btn.classList.toggle('active', btn.dataset.profileMode === (pt.smooth ? 'smooth' : 'sharp'));
            });
            const xEl = $('profile-x');
            const yEl = $('profile-y');
            if (xEl && document.activeElement !== xEl) xEl.value = fmt(pt.x, 1);
            if (yEl && document.activeElement !== yEl) yEl.value = fmt(pt.y, 1);
        }

        const closeBtn = $('btn-profile-close');
        if (closeBtn) {
            closeBtn.textContent = d.closed ? 'Otwórz profil (edytuj)' : 'Zamknij profil';
            closeBtn.classList.toggle('green', !!d.closed);
        }

        const createBtn = $('btn-create-poly');
        if (createBtn) createBtn.disabled = !(d.closed && n >= 3);
        const revolveBtn = $('btn-create-revolve');
        if (revolveBtn) revolveBtn.disabled = !(d.closed && n >= 3);

        const clearBtn = $('btn-profile-clear');
        if (clearBtn) clearBtn.disabled = n === 0;

        const status = $('profile-status');
        if (status) {
            const info = this.profilePlaneInfo(d.plane);
            let text;
            let ok = false;
            if (this.profileDrawMode) {
                if (n === 0) {
                    text = 'Kliknij na siatce ' + info.label + ', aby dodać pierwszy punkt.';
                } else if (d.closed) {
                    text = 'Profil zamknięty — przesuwaj punkty lub otwórz go, aby dodać nowe.';
                } else {
                    text = 'Klikaj na siatce, aby dodawać punkty · dwuklik na punkcie: twardy ↔ gładki.';
                }
            } else if (n === 0) {
                text = 'Kliknij „Rysuj na siatce”, aby dodać pierwszy punkt.';
            } else if (n < 3) {
                text = 'Dodaj jeszcze ' + (3 - n) + ' ' + this.profilePointWord(3 - n) +
                    (d.closed ? ' i otwórz profil.' : '.');
            } else if (!d.closed) {
                text = 'Profil otwarty — kliknij „Zamknij profil”, aby połączyć ostatni punkt z pierwszym.';
            } else {
                text = 'Profil zamknięty. Wyciągnij go lub utwórz bryłę obrotową.';
                ok = true;
            }
            status.textContent = text;
            status.classList.toggle('ok', ok);
        }

        this.updateProfileHud();
    }

    toggleProfileClosed() {
        const d = this.profileDraft;
        if (!d) return;
        if (!d.closed && d.points.length < 3) {
            this.toast('Do zamknięcia profilu potrzebne są co najmniej 3 punkty.', 'err');
            return;
        }
        d.closed = !d.closed;
        this.syncProfilePanel();
        this.updateProfilePreview();
        if (d.closed) {
            this.toast('Profil zamknięty — ostatni punkt połączony z pierwszym.', 'ok');
        }
    }

    clearProfile() {
        const d = this.profileDraft;
        if (!d || !d.points.length) return;
        const plane = this.profileDrawMode
            ? ((VIEWS[this.view] || VIEWS.persp).plane || 'xy')
            : d.plane;
        this.profileDraft = { points: [], closed: false, selected: -1, plane };
        this._profileHover = null;
        this._lastProfileClick = null;
        this.syncProfilePanel();
        this.updateProfilePreview();
        this.updateProfileHud();
        const info = this.profilePlaneInfo(plane);
        const text = info.u + ' — · ' + info.v + ' —';
        const cursor = $('profile-cursor');
        if (cursor) cursor.textContent = text;
        const coords = $('profile-draw-coords');
        if (coords) coords.textContent = text;
        this.toast('Wyczyszczono profil.', 'ok');
    }

    deleteProfilePoint() {
        const d = this.profileDraft;
        if (!d) return;
        const i = d.selected;
        if (i < 0 || i >= d.points.length) return;
        d.points.splice(i, 1);
        d.selected = d.points.length ? Math.min(i, d.points.length - 1) : -1;
        if (d.points.length < 3) d.closed = false;
        this.syncProfilePanel();
        this.updateProfilePreview();
    }

    setProfilePointSmooth(value) {
        const d = this.profileDraft;
        if (!d) return;
        const pt = d.points[d.selected];
        if (!pt) return;
        pt.smooth = !!value;
        this.syncProfilePanel();
        this.updateProfilePreview();
    }

    toggleProfileSmooth(index) {
        const d = this.profileDraft;
        if (!d || index < 0 || index >= d.points.length) return;
        d.selected = index;
        d.points[index].smooth = !d.points[index].smooth;
        this.syncProfilePanel();
        this.updateProfilePreview();
    }

    /* ------------------------------------------------------------
       GENERATORY GEOMETRII (mm, Z do góry)
       ------------------------------------------------------------ */
    buildCustomSolidGeometry(data, params) {
        const recipe = data.recipe || data.solidRecipe;
        if (!recipe) throw new Error('Brak definicji geometrii bryły własnej.');
        const values = Object.assign({}, params || {});
        (data.paramDefs || []).forEach((def) => {
            if (values[def.key] == null) values[def.key] = def.default;
        });
        const geometry = this.buildRecipeNode(recipe, values);
        geometry.computeBoundingBox();
        geometry.computeBoundingSphere();
        return geometry;
    }

    recipeNodeParams(node, vars) {
        const out = {};
        const assign = (source) => {
            Object.keys(source).forEach((key) => {
                if (RECIPE_RESERVED_KEYS.has(key)) return;
                out[key] = RECIPE_TEXT_KEYS.has(key)
                    ? source[key]
                    : resolveRecipeValue(source[key], vars);
            });
        };
        if (node.params && typeof node.params === 'object') assign(node.params);
        assign(node);
        return out;
    }

    applyRecipeTransform(geometry, node, vars) {
        const vec = (value, fallback) => {
            if (value == null) return fallback.slice();
            const resolved = resolveRecipeValue(value, vars);
            if (!Array.isArray(resolved)) return fallback.slice();
            return [
                num(resolved[0], fallback[0]),
                num(resolved[1], fallback[1]),
                num(resolved[2], fallback[2])
            ];
        };
        const position = vec(node.position != null ? node.position : (node.translate != null ? node.translate : node.offset), [0, 0, 0]);
        const rotation = vec(node.rotation != null ? node.rotation : node.rotate, [0, 0, 0]);
        const scale = vec(node.scale, [1, 1, 1]);

        const identity = position.every((v) => v === 0) &&
            rotation.every((v) => v === 0) &&
            scale.every((v) => v === 1);
        if (identity) return geometry;

        const quaternion = new THREE.Quaternion().setFromEuler(
            new THREE.Euler(rad(rotation[0]), rad(rotation[1]), rad(rotation[2]), 'XYZ')
        );
        const matrix = new THREE.Matrix4().compose(
            new THREE.Vector3(position[0], position[1], position[2]),
            quaternion,
            new THREE.Vector3(scale[0], scale[1], scale[2])
        );
        geometry.applyMatrix4(matrix);
        return geometry;
    }

    buildRecipeCsg(node, vars) {
        const defaultOp = node.operation || node.op || 'union';
        let result = null;
        const children = Array.isArray(node.children) ? node.children : null;

        if (children) {
            children.forEach((child) => {
                const childNode = child && child.shape && typeof child.shape === 'object' ? child.shape : child;
                const geometry = this.buildRecipeNode(childNode, vars);
                if (!result) {
                    result = geometry;
                    return;
                }
                const op = (child && (child.operation || child.op)) || defaultOp;
                result = this.csgGeometry(result, geometry, op);
            });
        } else {
            if (!node.a || !node.b) {
                throw new Error('Węzeł CSG wymaga pól „a” i „b” albo listy „children”.');
            }
            result = this.csgGeometry(
                this.buildRecipeNode(node.a, vars),
                this.buildRecipeNode(node.b, vars),
                defaultOp
            );
        }

        if (!result) throw new Error('Pusty węzeł CSG.');
        return result;
    }

    buildRecipeNode(node, vars) {
        if (!node || typeof node !== 'object' || Array.isArray(node)) {
            throw new Error('Nieprawidłowy węzeł geometrii.');
        }
        const type = String(node.type || '').toLowerCase();
        if (!type) throw new Error('Brak pola „type” w węźle geometrii.');

        let geometry;
        if (type === 'csg' || type === 'boolean') {
            geometry = this.buildRecipeCsg(node, vars);
        } else {
            const supported = ['box', 'cylinder', 'sphere', 'cone', 'pyramid', 'torus', 'washer', 'extrude', 'poly', 'revolve'];
            if (!supported.includes(type)) throw new Error('Nieznany typ bryły: ' + type);
            const params = this.recipeNodeParams(node, vars);
            geometry = this.buildGeometry(type, params, params);
        }

        if (!geometry) throw new Error('Nie udało się zbudować geometrii typu „' + type + '”.');
        return this.applyRecipeTransform(geometry, node, vars);
    }

    csgGeometry(a, b, opValue) {
        const raw = String(opValue || 'union').toLowerCase();
        const op = (raw === 'subtract' || raw === 'difference') ? 'subtract'
            : (raw === 'intersect' || raw === 'intersection') ? 'intersect'
                : 'union';

        let geometry = this.booleanGeometryManifoldSync(a, b, op);
        if (!geometry) geometry = this.booleanGeometryBvhSync(a, b, op);
        if (!geometry) throw new Error('Operacja CSG „' + raw + '” nie powiodła się.');
        if (!geometry.attributes.normal) geometry.computeVertexNormals();
        return this.applyCreaseNormals(geometry);
    }

    booleanGeometryManifoldSync(a, b, opType) {
        const wasm = this._manifold;
        if (!wasm) return null;
        const { Manifold, Mesh } = wasm;
        let ma = null;
        let mb = null;
        let result = null;
        try {
            const fakeObject = (geometry) => ({
                geometry,
                matrixWorld: new THREE.Matrix4(),
                updateMatrixWorld() {}
            });
            ma = new Manifold(this.geometryToManifoldMesh(fakeObject(a), Mesh));
            mb = new Manifold(this.geometryToManifoldMesh(fakeObject(b), Mesh));
            if (ma.status() !== 'NoError' || mb.status() !== 'NoError') return null;

            result = opType === 'subtract'
                ? Manifold.difference(ma, mb)
                : opType === 'intersect'
                    ? Manifold.intersection(ma, mb)
                    : Manifold.union(ma, mb);

            if (!result || result.status() !== 'NoError') return null;
            if (result.numTri && result.numTri() === 0) return null;
            return this.manifoldMeshToGeometry(result.getMesh());
        } catch (err) {
            console.warn('CSG Manifold dla bryły własnej nie powiodło się — używam zapasowego CSG.', err);
            return null;
        } finally {
            try { if (result && result.delete) result.delete(); } catch (e) { /* ignore */ }
            try { if (ma && ma.delete) ma.delete(); } catch (e) { /* ignore */ }
            try { if (mb && mb.delete) mb.delete(); } catch (e) { /* ignore */ }
        }
    }

    booleanGeometryBvhSync(a, b, opType) {
        try {
            if (!a.attributes.normal) a.computeVertexNormals();
            if (!b.attributes.normal) b.computeVertexNormals();

            const material = new THREE.MeshStandardMaterial();
            const brushA = new Brush(a, material);
            const brushB = new Brush(b, material);
            const evaluator = new Evaluator();
            evaluator.useGroups = false;
            evaluator.consolidateGroups = true;

            let op = ADDITION;
            if (opType === 'subtract') op = SUBTRACTION;
            if (opType === 'intersect') op = INTERSECTION;

            const result = evaluator.evaluate(brushA, brushB, op);
            if (!result || !result.geometry || !result.geometry.attributes.position ||
                result.geometry.attributes.position.count === 0) return null;
            return result.geometry;
        } catch (err) {
            console.warn('Zapasowe CSG dla bryły własnej nie powiodło się.', err);
            return null;
        }
    }

    buildGeometry(kind, p, ud) {
        const params = p || {};
        const data = ud || {};
        const dim = (v, fallback) => Math.max(0.1, num(v, fallback));
        const seg = (v, min = 3, max = 256) => clamp(Math.round(num(v, 32)), min, max);

        if (kind === 'solid') {
            return this.buildCustomSolidGeometry(data, params);
        }

        if (kind === 'box') {
            return new THREE.BoxGeometry(dim(params.w, 50), dim(params.d, 50), dim(params.h, 25));
        }

        if (kind === 'cylinder') {
            const g = new THREE.CylinderGeometry(
                dim(params.r, 18), dim(params.r, 18), dim(params.h, 40), seg(params.seg, 3, 256)
            );
            g.rotateX(Math.PI / 2);
            return g;
        }

        if (kind === 'sphere') {
            const s = seg(params.seg, 8, 160);
            return new THREE.SphereGeometry(dim(params.r, 22), s, Math.max(6, Math.round(s / 2)));
        }

        if (kind === 'cone') {
            const g = new THREE.ConeGeometry(dim(params.r, 20), dim(params.h, 45), seg(params.seg, 3, 256));
            g.rotateX(Math.PI / 2);
            return g;
        }

        if (kind === 'pyramid') {
            const g = new THREE.ConeGeometry(dim(params.r, 24), dim(params.h, 45), 4);
            g.rotateX(Math.PI / 2);
            g.rotateZ(Math.PI / 4);
            return g;
        }

        if (kind === 'torus') {
            const radius = dim(params.r, 24);
            const tube = Math.min(dim(params.tube, 7), radius * 0.92);
            return new THREE.TorusGeometry(
                radius, tube,
                Math.max(6, Math.round(seg(params.seg, 96, 256) / 4)),
                seg(params.seg, 96, 256)
            );
        }

        if (kind === 'washer') {
            const outer = dim(params.outer, 25);
            const inner = clamp(dim(params.inner, 13), 0.1, outer - 0.15);
            const h = dim(params.h, 10);
            const shape = new THREE.Shape();
            shape.absarc(0, 0, outer, 0, Math.PI * 2, false);
            const hole = new THREE.Path();
            hole.absarc(0, 0, inner, 0, Math.PI * 2, true);
            shape.holes.push(hole);
            return this.applyCreaseNormals(new THREE.ExtrudeGeometry(shape, {
                depth: h, bevelEnabled: false, curveSegments: seg(params.seg, 64, 256), steps: 1
            }));
        }

        if (kind === 'extrude') {
            const shape = this.buildShape2D(params);
            const h = dim(params.h, 12);
            const bevel = !!params.bevel;
            return this.applyCreaseNormals(new THREE.ExtrudeGeometry(shape, {
                depth: h,
                bevelEnabled: bevel,
                bevelThickness: bevel ? Math.min(0.9, h * 0.1) : 0,
                bevelSize: bevel ? Math.min(0.75, dim(params.a, 40) * 0.018) : 0,
                bevelSegments: bevel ? 2 : 0,
                curveSegments: 96,
                steps: 1
            }));
        }

        if (kind === 'revolve') {
            const source = Array.isArray(data.points) ? data.points
                : (params && Array.isArray(params.points) ? params.points : []);
            const pts = this.normalizeProfilePoints(source);
            if (pts.length < 3) throw new Error('Za mało punktów profilu');
            return this.applyCreaseNormals(this.buildRevolveGeometry(
                pts,
                data.plane || params.plane || 'xy',
                params.axis || data.axis || 'u',
                num(params.angle, num(data.angle, 360)),
                num(params.seg, 0)
            ));
        }

        if (kind === 'poly') {
            const source = Array.isArray(data.points) ? data.points
                : (params && Array.isArray(params.points) ? params.points : []);
            const pts = this.normalizeProfilePoints(source);
            if (pts.length < 3) throw new Error('Za mało punktów profilu');
            const shape = this.profileShapeFrom(pts, true);
            if (!shape) throw new Error('Nieprawidłowy profil');
            const geo = new THREE.ExtrudeGeometry(shape, {
                depth: dim(params.h, 8),
                bevelEnabled: false,
                curveSegments: 20,
                steps: 1
            });
            // Szkic powstaje na płaszczyźnie aktywnej siatki (XY, XZ lub YZ),
            // a wyciągnięcie idzie wzdłuż jej normalnej.
            const plane = data.plane || params.plane || 'xy';
            if (plane !== 'xy') {
                const b = this.profilePlaneBasis(plane);
                geo.applyMatrix4(new THREE.Matrix4().makeBasis(b.u, b.v, b.n));
            }
            return this.applyCreaseNormals(geo);
        }

        return null;
    }

    buildRevolveGeometry(rawPoints, plane, axis, angleDeg, segmentCount) {
        const samples = this.sampleProfileContour(rawPoints, true, 16);
        if (samples.length < 3) throw new Error('Za mało punktów profilu');

        const role = this.revolveAxisRole(axis, plane);
        const radiusOf = (s) => this.revolveRadiusOf(s, role);

        let minR = Infinity;
        let maxR = -Infinity;
        samples.forEach((s) => {
            const r = radiusOf(s);
            if (r < minR) minR = r;
            if (r > maxR) maxR = r;
        });
        if (maxR - minR < 1e-4 || Math.max(Math.abs(minR), Math.abs(maxR)) < 0.05) {
            throw new Error('Profil leży na osi obrotu');
        }
        if (minR < -1e-4 && maxR > 1e-4) {
            throw new Error('Profil przecina oś obrotu');
        }

        // Sprowadź promień na stronę dodatnią — kształt bryły pozostaje ten sam,
        // a upraszcza to wyznaczanie kierunku normalnych.
        if (maxR <= 1e-4) {
            samples.forEach((s) => {
                if (role === 'u') s.y = -s.y;
                else s.x = -s.x;
            });
        }

        // Kontur CCW gwarantuje normalne skierowane na zewnątrz.
        let area = 0;
        for (let i = 0; i < samples.length; i++) {
            const a = samples[i];
            const b = samples[(i + 1) % samples.length];
            area += a.x * b.y - b.x * a.y;
        }
        if (area < 0) samples.reverse();

        const angle = rad(clamp(Math.abs(num(angleDeg, 360)), 0.5, 360));
        const full = angle >= Math.PI * 2 - 1e-6;
        const segs = clamp(
            Math.round(num(segmentCount, 0)) ||
                (full ? 64 : Math.max(10, Math.round(64 * angle / (Math.PI * 2)))),
            3, 512
        );
        const rings = full ? segs : segs + 1;

        const basis = this.profilePlaneBasis(plane);
        const U = basis.u;
        const V = basis.v;
        const N = basis.n;

        // Trzy możliwe osie obrotu:
        //  'u' — oś = pierwsza oś szkicu; profil x wzdłuż osi, y = promień (płaszczyzna V–N),
        //  'v' — oś = druga oś szkicu; profil y wzdłuż osi, x = promień (płaszczyzna U–N),
        //  'n' — oś = normalna szkicu; profil y wzdłuż osi, x = promień (płaszczyzna U–V).
        // W każdej chwili obrotu punkt = x * dirX(θ) + y * dirY(θ).
        let axial;
        let radialStart;
        let radialSecond;
        if (role === 'u') {
            axial = U;
            radialStart = V;
            radialSecond = N;
        } else if (role === 'v') {
            axial = V;
            radialStart = U;
            radialSecond = N;
        } else {
            axial = N;
            radialStart = U;
            radialSecond = V;
        }

        const radialAt = (theta) => radialStart.clone()
            .multiplyScalar(Math.cos(theta))
            .addScaledVector(radialSecond, Math.sin(theta));
        // Dla 'u' profil X jest wzdłuż osi, a Y w płaszczyźnie obrotu;
        // dla 'v' i 'n' jest odwrotnie.
        const dirXAt = (theta) => (role === 'u' ? axial : radialAt(theta));
        const dirYAt = (theta) => (role === 'u' ? radialAt(theta) : axial);

        const posAt = (s, theta) => new THREE.Vector3()
            .addScaledVector(dirXAt(theta), s.x)
            .addScaledVector(dirYAt(theta), s.y);
        const normalAt = (n2, theta) => new THREE.Vector3()
            .addScaledVector(dirXAt(theta), n2.x)
            .addScaledVector(dirYAt(theta), n2.y)
            .normalize();

        const positions = [];
        const normals = [];
        const pushTri = (p1, n1, p2, n2, p3, n3) => {
            positions.push(p1.x, p1.y, p1.z, p2.x, p2.y, p2.z, p3.x, p3.y, p3.z);
            normals.push(n1.x, n1.y, n1.z, n2.x, n2.y, n2.z, n3.x, n3.y, n3.z);
        };

        const n = samples.length;
        const thetas = [];
        for (let k = 0; k < rings; k++) thetas.push(angle * (k / segs));

        const edgeNormals = [];
        for (let i = 0; i < n; i++) {
            const a = samples[i];
            const b = samples[(i + 1) % n];
            let dx = b.x - a.x;
            let dy = b.y - a.y;
            const len = Math.hypot(dx, dy) || 1;
            dx /= len;
            dy /= len;
            edgeNormals.push({ x: dy, y: -dx });
        }

        for (let k = 0; k < segs; k++) {
            const k2 = full ? (k + 1) % segs : k + 1;
            const t1 = thetas[k];
            const t2 = thetas[k2];
            for (let i = 0; i < n; i++) {
                const i2 = (i + 1) % n;
                const en = edgeNormals[i];
                const p00 = posAt(samples[i], t1);
                const p01 = posAt(samples[i2], t1);
                const p11 = posAt(samples[i2], t2);
                const p10 = posAt(samples[i], t2);
                const nA = normalAt(en, t1);
                const nB = normalAt(en, t2);
                if (role === 'n') {
                    // Baza (promień, normalna) jest lewoskrętna względem obrotu,
                    // więc nawinięcie trójkątów trzeba odwrócić.
                    pushTri(p00, nA, p11, nB, p01, nA);
                    pushTri(p00, nA, p10, nB, p11, nB);
                } else {
                    pushTri(p00, nA, p01, nA, p11, nB);
                    pushTri(p00, nA, p11, nB, p10, nB);
                }
            }
        }

        if (!full) {
            const cap = THREE.ShapeUtils.triangulateShape(
                samples.map((s) => new THREE.Vector2(s.x, s.y)), []
            );
            const tEnd = angle;
            // Na początku zakresu bryła leży po stronie dodatniego kąta,
            // więc dekiel patrzy w stronę -radialSecond; na końcu — w stronę obrotu.
            const startN = radialSecond.clone().negate().normalize();
            const endN = radialStart.clone()
                .multiplyScalar(-Math.sin(tEnd))
                .addScaledVector(radialSecond, Math.cos(tEnd))
                .normalize();

            const pushCapTri = (i0, i1, i2, theta, normal) => {
                const p0 = posAt(samples[i0], theta);
                const p1 = posAt(samples[i1], theta);
                const p2 = posAt(samples[i2], theta);
                const face = new THREE.Vector3()
                    .subVectors(p1, p0)
                    .cross(new THREE.Vector3().subVectors(p2, p0));
                // Nawinięcie dekla zależy od osi obrotu — dobierz je do normalnej.
                if (face.dot(normal) < 0) pushTri(p0, normal, p2, normal, p1, normal);
                else pushTri(p0, normal, p1, normal, p2, normal);
            };

            cap.forEach((tri) => {
                pushCapTri(tri[0], tri[1], tri[2], 0, startN);
                pushCapTri(tri[0], tri[1], tri[2], tEnd, endN);
            });
        }

        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
        geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
        geo.computeBoundingBox();
        geo.computeBoundingSphere();
        return geo;
    }

    buildShape2D(p) {
        const shape = new THREE.Shape();
        const a = Math.max(0.1, num(p.a, 40));
        const b = Math.max(0.1, num(p.b, 30));

        if (p.shape === 'rect') {
            const w = a / 2;
            const d = b / 2;
            shape.moveTo(-w, -d);
            shape.lineTo(w, -d);
            shape.lineTo(w, d);
            shape.lineTo(-w, d);
            shape.closePath();
            return shape;
        }

        if (p.shape === 'circle') {
            shape.absarc(0, 0, a / 2, 0, Math.PI * 2, false);
            return shape;
        }

        if (p.shape === 'hex') {
            this.polygonShape(shape, 6, a / 2, 0);
            return shape;
        }

        if (p.shape === 'oct') {
            this.polygonShape(shape, 8, a / 2, Math.PI / 8);
            return shape;
        }

        if (p.shape === 'ring') {
            const outer = a / 2;
            const inner = clamp(b / 2, 0.05, outer - 0.1);
            shape.absarc(0, 0, outer, 0, Math.PI * 2, false);
            const hole = new THREE.Path();
            hole.absarc(0, 0, inner, 0, Math.PI * 2, true);
            shape.holes.push(hole);
            return shape;
        }

        if (p.shape === 'star') {
            const outer = a / 2;
            const inner = clamp(b / 2, outer * 0.08, outer * 0.94);
            const count = 10;
            for (let i = 0; i < count; i++) {
                const r = i % 2 === 0 ? outer : inner;
                const ang = -Math.PI / 2 + (i / count) * Math.PI * 2;
                const x = Math.cos(ang) * r;
                const y = Math.sin(ang) * r;
                if (i === 0) shape.moveTo(x, y);
                else shape.lineTo(x, y);
            }
            shape.closePath();
            return shape;
        }

        shape.absarc(0, 0, a / 2, 0, Math.PI * 2, false);
        return shape;
    }

    polygonShape(shape, sides, radius, offset) {
        for (let i = 0; i < sides; i++) {
            const ang = (offset || 0) + (i / sides) * Math.PI * 2;
            const x = Math.cos(ang) * radius;
            const y = Math.sin(ang) * radius;
            if (i === 0) shape.moveTo(x, y);
            else shape.lineTo(x, y);
        }
        shape.closePath();
    }

    /* ------------------------------------------------------------
       OBIEKTY / MATERIAŁY / KRAWĘDZIE
       ------------------------------------------------------------ */
    createMeshObject(geometry, userData, baseName) {
        const ud = userData || {};
        const kind = ud.kind || 'custom';
        const name = baseName
            ? this.uniqueName(baseName)
            : this.autoName(ud.solidName || KIND_LABELS[kind] || 'Obiekt');

        let color = 0x7ea8c6;
        if (kind === 'import') color = 0x93a6b5;
        if (kind === 'csg') color = 0x9d8fc0;
        if (kind === 'extrude' || kind === 'poly' || kind === 'revolve') color = 0x97afc1;
        if (kind === 'solid' && /^#[0-9a-f]{6}$/i.test(String(ud.color || ''))) {
            color = new THREE.Color(ud.color).getHex();
        }

        const material = new THREE.MeshStandardMaterial({
            color,
            roughness: 0.55,
            metalness: 0.07,
            polygonOffset: true,
            polygonOffsetFactor: 1,
            polygonOffsetUnits: 1
        });

        const mesh = new THREE.Mesh(geometry, material);
        mesh.name = name;
        mesh.userData = ud ? JSON.parse(JSON.stringify(ud)) : {};
        this.scene.add(mesh);
        this.objects.push(mesh);

        this.addEdges(mesh);
        this.applyShadingToMesh(mesh);
        this.invalidate();
        return mesh;
    }

    autoName(base) {
        let name;
        do {
            name = base + '_' + String(this.counter++).padStart(2, '0');
        } while (this.objects.some((o) => o.name === name));
        return name;
    }

    uniqueName(base) {
        let name = String(base || 'Model').trim() || 'Model';
        if (!this.objects.some((o) => o.name === name)) return name;
        const root = name;
        let i = 2;
        while (this.objects.some((o) => o.name === name)) {
            name = root + '_' + i;
            i++;
        }
        return name;
    }

    addEdges(mesh) {
        if (!mesh || !mesh.geometry) return;
        if (mesh.getObjectByName('__edges')) return;
        if (triCount(mesh.geometry) > MAX_EDGE_TRIANGLES) return;

        const geo = new THREE.EdgesGeometry(mesh.geometry, 28);
        if (!geo.attributes.position || geo.attributes.position.count > 160000) {
            geo.dispose();
            return;
        }

        const mat = new THREE.LineBasicMaterial({
            color: 0x0c0f12,
            transparent: true,
            opacity: 0.55,
            depthWrite: false
        });
        const line = new THREE.LineSegments(geo, mat);
        line.name = '__edges';
        line.raycast = () => {};
        line.renderOrder = 1;
        mesh.add(line);
    }

    removeEdges(mesh) {
        const old = mesh && mesh.getObjectByName('__edges');
        if (!old) return;
        mesh.remove(old);
        if (old.geometry) old.geometry.dispose();
        if (old.material) old.material.dispose();
    }

    refreshEdges(mesh) {
        this.removeEdges(mesh);
        this.addEdges(mesh);
        this.applyShadingToMesh(mesh);
    }

    /* ------------------------------------------------------------
       EDYCJA PUNKTÓW (WIERZCHOŁKÓW) BRYŁY
       ------------------------------------------------------------ */
    countUniqueVertices(geometry) {
        if (!geometry || !geometry.attributes || !geometry.attributes.position) return 0;
        if (this._vertexCountCache && this._vertexCountCache.has(geometry)) {
            return this._vertexCountCache.get(geometry);
        }
        const pos = geometry.attributes.position;
        const seen = new Set();
        let count = 0;
        for (let i = 0; i < pos.count; i++) {
            const key = Math.round(pos.getX(i) * 1000) + '|' +
                Math.round(pos.getY(i) * 1000) + '|' +
                Math.round(pos.getZ(i) * 1000);
            if (!seen.has(key)) {
                seen.add(key);
                count++;
                if (count > MAX_EDIT_POINTS) break;
            }
        }
        if (this._vertexCountCache) this._vertexCountCache.set(geometry, count);
        return count;
    }

    updateMouseFromEvent(e) {
        const rect = this.renderer.domElement.getBoundingClientRect();
        this.mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        this.mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    }

    initVertexEditing() {
        if (this.vertexHandles) return;

        this.vertexHandles = new THREE.Group();
        this.vertexHandles.name = '__vertexhandles';
        this.vertexHandles.visible = false;
        this.scene.add(this.vertexHandles);

        // Niewidzialny punkt zaczepienia gizma (strzałki X/Y/Z) dla wybranego wierzchołka.
        this._vertexAnchor = new THREE.Object3D();
        this._vertexAnchor.name = '__vertexgizmo';
        this.scene.add(this._vertexAnchor);

        this._vertexSphereGeo = new THREE.SphereGeometry(1, 12, 8);
        this._vertexSphereMat = new THREE.MeshBasicMaterial({
            color: 0xffb15c,
            depthTest: false,
            transparent: true,
            opacity: 0.96,
            toneMapped: false
        });
        this._vertexSphereMatSelected = new THREE.MeshBasicMaterial({
            color: 0xffffff,
            depthTest: false,
            transparent: true,
            opacity: 1,
            toneMapped: false
        });

        // Przeciąganie strzałek gizma modyfikuje geometrię wybranego punktu.
        this.transform.addEventListener('objectChange', () => {
            if (this._vertexSelected >= 0 && this.transform.object === this._vertexAnchor) {
                this.updateVertexGizmoDrag();
            }
        });

        this.transform.addEventListener('mouseUp', () => {
            if (this._vertexGizmoDrag) this.endVertexGizmoDrag(false);
        });

        const el = this.renderer.domElement;

        const down = (e) => {
            if (!this.vertexEditEnabled || e.button !== 0) return;
            const hit = this.pickVertexHandle(e);
            if (!hit) return;
            e.stopImmediatePropagation();
            e.preventDefault();
            // Przerwij ewentualne mapowanie Shift+LPM.
            if (this.orbit) this.orbit.mouseButtons.LEFT = null;
            this._shiftLeftRotating = false;
            this.beginVertexDrag(hit, e);
        };

        const move = (e) => {
            if (this._vertexDrag) {
                e.stopImmediatePropagation();
                this.updateVertexDrag(e);
                return;
            }
            if (!this.vertexEditEnabled) return;
            el.style.cursor = this.pickVertexHandle(e) ? 'grab' : '';
        };

        const up = (e) => {
            if (!this._vertexDrag) return;
            e.stopImmediatePropagation();
            this.endVertexDrag(false);
        };

        const cancel = () => {
            if (this._vertexDrag) this.endVertexDrag(true);
        };

        el.addEventListener('pointerdown', down, true);
        el.addEventListener('pointermove', move, true);
        el.addEventListener('pointerup', up, true);
        el.addEventListener('pointercancel', cancel, true);
        window.addEventListener('blur', cancel);
    }

    pickVertexHandle(e) {
        if (!this.selected || !this.vertexHandles || !this.vertexHandles.visible) return null;
        this.updateMouseFromEvent(e);
        this.raycaster.setFromCamera(this.mouse, this.activeCamera);
        this.vertexHandles.updateMatrixWorld(true);
        const hits = this.raycaster.intersectObjects(this.vertexHandles.children, false);
        return hits.length ? hits[0] : null;
    }

    toggleVertexEdit(force) {
        const next = force == null ? !this.vertexEditEnabled : !!force;

        if (next && this.selectedObjects.length > 1) {
            this.toast('Punkty można edytować tylko dla jednego obiektu — odznacz pozostałe.', 'err');
            return;
        }

        if (next && this.selected && this.selected.visible === false) {
            this.toast('Pokaż obiekt, aby edytować jego punkty.', 'err');
            return;
        }

        if (next && this.tool === 'ruler') this.setTool('select');
        if (!next) this.clearVertexSelection();

        if (next && this.selected) {
            const count = this.countUniqueVertices(this.selected.geometry);
            if (count > MAX_EDIT_POINTS) {
                this.vertexEditEnabled = false;
                this.refreshVertexHandles();
                this.refreshModifyPanel();
                this.toast('Ta bryła ma ' + count + ' punktów (limit ' + MAX_EDIT_POINTS +
                    '). Zmniejsz segmentację, aby edytować punkty.', 'err');
                return;
            }
            this.transform.detach();
        }

        this.vertexEditEnabled = next;
        this.refreshVertexHandles();
        this.refreshModifyPanel();
        if (!next) this.renderer.domElement.style.cursor = '';

        if (!next && this.selected && this.selectedObjects.length === 1) {
            if (this.isTransformTool()) {
                const mode = this.tool === 'move' ? 'translate' : this.tool;
                this.transform.setMode(mode);
                this.transform.attach(this.selected);
            } else {
                this.transform.detach();
            }
        }
        if (next) {
            this.toast('Tryb punktów: kliknij punkt, aby pokazać osie, lub przeciągnij go swobodnie.', 'ok');
        }
    }

    refreshVertexHandles() {
        if (!this.vertexHandles) return;
        this.invalidate();
        this.vertexHandles.clear();
        this._vertexGroups = [];

        const mesh = this.selected;
        if (!mesh || !this.vertexEditEnabled || !mesh.geometry || mesh.visible === false) {
            this.vertexHandles.visible = false;
            this.syncVertexGizmo();
            return;
        }

        const pos = mesh.geometry.attributes && mesh.geometry.attributes.position;
        if (!pos) {
            this.vertexHandles.visible = false;
            this.syncVertexGizmo();
            return;
        }

        const map = new Map();
        const groups = [];
        let tooMany = false;
        for (let i = 0; i < pos.count; i++) {
            const key = Math.round(pos.getX(i) * 1000) + '|' +
                Math.round(pos.getY(i) * 1000) + '|' +
                Math.round(pos.getZ(i) * 1000);
            let g = map.get(key);
            if (!g) {
                g = { pos: new THREE.Vector3(pos.getX(i), pos.getY(i), pos.getZ(i)), indices: [] };
                map.set(key, g);
                groups.push(g);
                if (groups.length > MAX_EDIT_POINTS) { tooMany = true; break; }
            }
            g.indices.push(i);
        }

        if (tooMany) {
            this.vertexHandles.visible = false;
            this.vertexEditEnabled = false;
            this.clearVertexSelection();
            return;
        }

        // Zachowaj wybór punktu po przebudowie uchwytów — szukamy go po pozycji,
        // bo kolejność wierzchołków może się zmienić po edycji parametrów bryły.
        if (this._vertexSelected >= 0) {
            const want = this._vertexSelectedPos;
            let best = -1;
            let bestD = Infinity;
            if (want) {
                groups.forEach((g, i) => {
                    const d = g.pos.distanceToSquared(want);
                    if (d < bestD) { bestD = d; best = i; }
                });
            }
            if (best >= 0 && bestD <= 1e-4) {
                this._vertexSelected = best;
                this._vertexSelectedPos = groups[best].pos.clone();
            } else {
                this._vertexSelected = -1;
                this._vertexSelectedPos = null;
            }
        }

        mesh.updateMatrixWorld(true);

        groups.forEach((g, i) => {
            const selected = i === this._vertexSelected;
            const dot = new THREE.Mesh(
                this._vertexSphereGeo,
                selected ? this._vertexSphereMatSelected : this._vertexSphereMat
            );
            dot.userData.vertexIndex = i;
            dot.renderOrder = 1000;
            this.vertexHandles.add(dot);
        });

        this._vertexGroups = groups;
        this.vertexHandles.visible = true;
        this.updateVertexHandlePositions();
        this.syncVertexGizmo();
        this.invalidate();
    }

    updateVertexHandlePositions() {
        const mesh = this.selected;
        if (!mesh || !this.vertexHandles || !this.vertexHandles.visible) return;
        mesh.updateMatrixWorld();
        const tmp = this._vertexTmp || (this._vertexTmp = new THREE.Vector3());
        const children = this.vertexHandles.children;
        const rect = this.renderer.domElement.getBoundingClientRect();
        const camera = this.activeCamera;
        const viewH = Math.max(1, rect.height);
        const tanHalf = camera.isPerspectiveCamera ? Math.tan(rad(camera.fov / 2)) : 0;
        const orthoPerPx = camera.isOrthographicCamera
            ? (camera.top - camera.bottom) / camera.zoom / viewH
            : 0;
        // Stały rozmiar na ekranie (w pikselach), niezależny od zoomu i skali modelu.
        const radiusPx = 3;

        for (let i = 0; i < children.length && i < this._vertexGroups.length; i++) {
            tmp.copy(this._vertexGroups[i].pos);
            mesh.localToWorld(tmp);
            const dot = children[i];
            dot.position.copy(tmp);
            const worldPerPixel = camera.isPerspectiveCamera
                ? (2 * camera.position.distanceTo(tmp) * tanHalf) / viewH
                : orthoPerPx;
            const selected = i === this._vertexSelected;
            dot.scale.setScalar(Math.max(0.001, worldPerPixel * radiusPx * (selected ? 1.35 : 1)));
        }
        this.syncVertexGizmo();
    }

    /* ------------------------------------------------------------
       GIZMO WYBRANEGO PUNKTU (strzałki X/Y/Z jak przy przesuwaniu obiektu)
       ------------------------------------------------------------ */
    vertexHintHtml() {
        const snap = this.snapEnabled ? fmt(this.snapSize, 2) + ' mm' : 'wyłączony';
        if (this._vertexSelected >= 0) {
            return 'Punkt wybrany — przeciągaj <b>strzałki X / Y / Z</b>, aby przesunąć go wzdłuż osi, ' +
                'albo złap biały punkt, aby przesunąć go swobodnie. Snap: <b>' + snap + '</b>.';
        }
        return 'Kliknij punkt, aby pokazać <b>strzałki osi</b>, lub przeciągnij pomarańczowy punkt, ' +
            'aby przesunąć go swobodnie. Snap: <b>' + snap + '</b>.';
    }

    updatePointEditHint() {
        const hint = document.querySelector('#modify-content .pointedit-hint');
        if (hint && this.vertexEditEnabled) hint.innerHTML = this.vertexHintHtml();
    }

    selectVertex(index) {
        if (!this.vertexEditEnabled || !this.selected) return;
        const group = this._vertexGroups[index];
        if (!group) return;

        this._vertexSelected = index;
        this._vertexSelectedPos = group.pos.clone();

        const children = this.vertexHandles ? this.vertexHandles.children : [];
        for (let i = 0; i < children.length; i++) {
            const selected = i === index;
            children[i].material = selected ? this._vertexSphereMatSelected : this._vertexSphereMat;
        }
        this.updateVertexHandlePositions();
        this.updatePointEditHint();
        this.invalidate();
    }

    clearVertexSelection() {
        const had = this._vertexSelected >= 0;
        this._vertexSelected = -1;
        this._vertexSelectedPos = null;
        this._vertexGizmoDrag = null;
        if (this._vertexAnchor && this.transform && this.transform.object === this._vertexAnchor) {
            this.transform.detach();
        }
        if (had) this.updatePointEditHint();
        this.invalidate();
        return had;
    }

    syncVertexGizmo() {
        if (!this._vertexAnchor || !this.transform) return;

        const active = this.vertexEditEnabled &&
            !!this.selected &&
            this.vertexHandles && this.vertexHandles.visible &&
            this._vertexSelected >= 0 &&
            this._vertexSelected < this._vertexGroups.length;

        if (!active) {
            this._vertexSelected = -1;
            this._vertexSelectedPos = null;
            if (this.transform.object === this._vertexAnchor) this.transform.detach();
            return;
        }

        const group = this._vertexGroups[this._vertexSelected];
        this.selected.updateMatrixWorld(true);
        this._vertexAnchor.position.copy(this.selected.localToWorld(group.pos.clone()));
        this._vertexAnchor.quaternion.identity();
        this._vertexAnchor.scale.set(1, 1, 1);
        this._vertexAnchor.updateMatrixWorld(true);

        if (this.transform.object !== this._vertexAnchor) {
            this.transform.setMode('translate');
            this.transform.setSpace('world');
            this.transform.attach(this._vertexAnchor);
        }
    }

    updateVertexGizmoDrag() {
        const mesh = this.selected;
        const group = this._vertexGroups[this._vertexSelected];
        if (!mesh || !group) return;

        if (!this._vertexGizmoDrag) {
            this._vertexGizmoDrag = { oldGeometry: mesh.geometry, cloned: false, moved: false };
        }
        const d = this._vertexGizmoDrag;

        if (!d.cloned) {
            d.oldGeometry = mesh.geometry;
            mesh.geometry = mesh.geometry.clone();
            d.cloned = true;
        }

        mesh.updateMatrixWorld(true);
        const local = mesh.worldToLocal(this._vertexAnchor.position.clone());
        const attr = mesh.geometry.attributes.position;
        for (let k = 0; k < group.indices.length; k++) {
            attr.setXYZ(group.indices[k], local.x, local.y, local.z);
        }
        attr.needsUpdate = true;
        group.pos.copy(local);
        this._vertexSelectedPos = local.clone();
        d.moved = true;

        mesh.geometry.computeVertexNormals();
        mesh.geometry.computeBoundingBox();
        mesh.geometry.computeBoundingSphere();

        const dot = this.vertexHandles.children[this._vertexSelected];
        if (dot) dot.position.copy(this._vertexAnchor.position);

        if (mesh.userData.kind !== 'custom') {
            mesh.userData.editedFrom = mesh.userData.kind || 'custom';
            mesh.userData.kind = 'custom';
            mesh.userData.params = {};
        }

        if (triCount(mesh.geometry) <= 6000) this.refreshEdges(mesh);
        this.updateLiveUI();
        this.invalidate();
    }

    endVertexGizmoDrag(cancelled) {
        const d = this._vertexGizmoDrag;
        if (!d) return;
        this._vertexGizmoDrag = null;
        this.invalidate();

        const mesh = this.selected;
        if (!mesh) return;

        if (cancelled) {
            if (d.cloned) mesh.geometry = d.oldGeometry;
            this.refreshSelectionStats();
            this.refreshModifyPanel();
            return;
        }

        if (!d.moved) {
            this.refreshModifyPanel();
            return;
        }

        this.refreshEdges(mesh);
        this.refreshSelectionStats();
        this.refreshModifyPanel();
        this.refreshSceneList();
        this.invalidate();
        this.toast('Punkt przesunięty wzdłuż osi — bryła zaktualizowana.', 'ok');
    }

    beginVertexDrag(hit, e) {
        const mesh = this.selected;
        const gi = hit.object.userData.vertexIndex;
        const group = this._vertexGroups[gi];
        if (!mesh || !group) return;

        const world = mesh.localToWorld(group.pos.clone());
        const normal = new THREE.Vector3();
        this.activeCamera.getWorldDirection(normal);
        const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, world);

        this.updateMouseFromEvent(e);
        this.raycaster.setFromCamera(this.mouse, this.activeCamera);
        const planeHit = new THREE.Vector3();
        this.raycaster.ray.intersectPlane(plane, planeHit);
        const offset = planeHit ? world.clone().sub(planeHit) : new THREE.Vector3();

        this._vertexDrag = {
            mesh,
            group,
            handle: hit.object,
            plane,
            offset,
            geometry: mesh.geometry,
            oldGeometry: mesh.geometry,
            cloned: false,
            moved: false,
            pointerId: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            original: group.pos.clone()
        };

        // Kliknięcie punktu od razu go wybiera i pokazuje gizmo z osiami.
        this.selectVertex(gi);

        try { this.renderer.domElement.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
        this.orbit.enabled = false;
        this.renderer.domElement.style.cursor = 'grabbing';
    }

    updateVertexDrag(e) {
        const d = this._vertexDrag;
        if (!d) return;

        // Martwa strefa: samo kliknięcie nie deformuje bryły — wybiera punkt.
        if (!d.moved) {
            const dx = e.clientX - d.startX;
            const dy = e.clientY - d.startY;
            if (Math.hypot(dx, dy) < 4) return;
        }

        this.updateMouseFromEvent(e);
        this.raycaster.setFromCamera(this.mouse, this.activeCamera);
        const p = new THREE.Vector3();
        if (!this.raycaster.ray.intersectPlane(d.plane, p)) return;
        p.add(d.offset);

        if (this.snapEnabled) {
            const step = Math.max(0.05, num(this.snapSize, 1));
            p.x = Math.round(p.x / step) * step;
            p.y = Math.round(p.y / step) * step;
            p.z = Math.round(p.z / step) * step;
        }

        if (!d.cloned) {
            d.oldGeometry = d.mesh.geometry;
            d.mesh.geometry = d.mesh.geometry.clone();
            d.geometry = d.mesh.geometry;
            d.cloned = true;
        }

        const local = d.mesh.worldToLocal(p.clone());
        const attr = d.geometry.attributes.position;
        for (let k = 0; k < d.group.indices.length; k++) {
            attr.setXYZ(d.group.indices[k], local.x, local.y, local.z);
        }
        attr.needsUpdate = true;
        d.group.pos.copy(local);
        d.moved = true;

        if (d.group === this._vertexGroups[this._vertexSelected]) {
            this._vertexSelectedPos = local.clone();
            if (this._vertexAnchor) {
                this._vertexAnchor.position.copy(p);
                this._vertexAnchor.updateMatrixWorld(true);
            }
        }

        d.geometry.computeVertexNormals();
        d.geometry.computeBoundingBox();
        d.geometry.computeBoundingSphere();

        d.handle.position.copy(p);
        if (triCount(d.geometry) <= 6000) this.refreshEdges(d.mesh);
        this.updateLiveUI();
        this.invalidate();
    }

    endVertexDrag(cancelled) {
        const d = this._vertexDrag;
        if (!d) return;
        this._vertexDrag = null;
        this.invalidate();
        try { this.renderer.domElement.releasePointerCapture(d.pointerId); } catch (err) { /* ignore */ }
        this.orbit.enabled = true;
        this.renderer.domElement.style.cursor = '';

        if (cancelled) {
            if (d.cloned) {
                d.mesh.geometry = d.oldGeometry;
                d.group.pos.copy(d.original);
                this.refreshEdges(d.mesh);
            }
            if (this._vertexSelected >= 0) this._vertexSelectedPos = d.original.clone();
            this.refreshSelectionStats();
            this.refreshModifyPanel();
            return;
        }

        if (!d.moved) {
            // Samo kliknięcie: punkt zaznaczony, gizmo z osiami pozostaje widoczne.
            this.refreshModifyPanel();
            return;
        }

        if (d.mesh.userData.kind !== 'custom') {
            d.mesh.userData.editedFrom = d.mesh.userData.kind || 'custom';
            d.mesh.userData.kind = 'custom';
            d.mesh.userData.params = {};
        }

        this.refreshEdges(d.mesh);
        this.refreshSelectionStats();
        this.refreshModifyPanel();
        this.refreshSceneList();
        this.commit();
        this.invalidate();
        this.toast('Punkt przesunięty — bryła zaktualizowana.', 'ok');
    }

    placeOnBed(mesh) {
        if (!mesh) return;
        mesh.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(mesh);
        if (box.isEmpty()) return;
        mesh.position.z -= box.min.z;
        mesh.updateMatrixWorld(true);
        this.invalidate();
    }

    /* ------------------------------------------------------------
       ZAZNACZANIE
       ------------------------------------------------------------ */
    isSelected(mesh) {
        return !!mesh && this.selectedObjects.includes(mesh);
    }

    selectObject(mesh, opts = {}) {
        if (mesh && !this.objects.includes(mesh)) mesh = null;
        if (mesh === this.selected && this.selectedObjects.length <= (mesh ? 1 : 0)) {
            if (!opts.silent) this.refreshAll();
            this.invalidate();
            return;
        }
        this.setSelection(mesh ? [mesh] : [], mesh, opts);
    }

    toggleObjectSelection(mesh) {
        if (!mesh || !this.objects.includes(mesh)) return;
        const list = this.selectedObjects.slice();
        const idx = list.indexOf(mesh);
        let active = this.selected;

        if (idx >= 0) {
            list.splice(idx, 1);
            if (this.selected === mesh) active = list.length ? list[list.length - 1] : null;
        } else {
            list.push(mesh);
            active = mesh;
        }
        this.setSelection(list, active);
    }

    setSelection(meshes, active = null, opts = {}) {
        const list = [];
        (meshes || []).forEach((mesh) => {
            if (mesh && this.objects.includes(mesh) && !list.includes(mesh)) list.push(mesh);
        });
        if (active && !list.includes(active)) active = null;
        if (!active && list.length) active = list[list.length - 1];

        const prev = this.selectedObjects.slice();

        if (this._vertexSelected >= 0) this.clearVertexSelection();
        if (list.length > 1 && this.vertexEditEnabled) {
            this.vertexEditEnabled = false;
            if (this.vertexHandles) this.vertexHandles.visible = false;
            this.renderer.domElement.style.cursor = '';
        }

        prev.forEach((mesh) => {
            if (!list.includes(mesh)) this.highlight(mesh, false);
        });
        list.forEach((mesh) => this.highlight(mesh, true));

        this.selectedObjects = list;
        this.selected = active;

        if (active) {
            const isVisible = active.visible !== false;
            if (isVisible) {
                this.selectionHelper.setFromObject(active);
                this.selectionHelper.visible = true;
            } else {
                this.selectionHelper.visible = false;
            }
            this.resetAnalysis();
            if (list.length === 1 && isVisible && this.isTransformTool() && !this.vertexEditEnabled) {
                const mode = this.tool === 'move' ? 'translate' : this.tool;
                this.transform.setMode(mode);
                this.transform.attach(active);
            } else {
                this.transform.detach();
            }
        } else {
            this.selectionHelper.visible = false;
            this.transform.detach();
            this.resetAnalysis();
        }

        if (!opts.silent) this.refreshAll();
        this.invalidate();
    }

    highlight(mesh, on) {
        if (!mesh || !mesh.material) return;
        mesh.material.emissive.setHex(on ? 0x6a3b0f : 0x000000);
        mesh.material.emissiveIntensity = on ? 0.48 : 1;
        mesh.material.needsUpdate = true;

        const edges = mesh.getObjectByName('__edges');
        if (edges) {
            edges.material.color.setHex(on ? 0xffb15c : 0x0c0f12);
            edges.material.opacity = on ? 1 : 0.55;
        }
        this.invalidate();
    }

    /* ------------------------------------------------------------
       USUWANIE / DUPLIKOWANIE / NOWA SCENA
       ------------------------------------------------------------ */
    deleteSelected() {
        const list = this.selectedObjects.slice();
        if (!list.length) {
            this.toast('Najpierw zaznacz obiekt do usunięcia.', 'err');
            return;
        }

        const names = list.map((o) => o.name);
        this.clearVertexSelection();
        this.transform.detach();
        this.selectionHelper.visible = false;
        this.selectedObjects = [];
        this.selected = null;
        list.forEach((mesh) => {
            this.highlight(mesh, false);
            this.removeObject(mesh, true);
        });

        this.refreshAll();
        this.commit();
        if (list.length === 1) this.toast('Usunięto: ' + names[0], 'ok');
        else this.toast('Usunięto ' + list.length + ' obiektów.', 'ok');
    }

    deleteObject(mesh) {
        if (!mesh || !this.objects.includes(mesh)) return;
        const name = mesh.name;
        this.removeObject(mesh, true);
        this.refreshAll();
        this.commit();
        this.toast('Usunięto: ' + name, 'ok');
    }

    setObjectVisible(mesh, visible) {
        if (!mesh || !this.objects.includes(mesh)) return;
        const next = visible !== false;
        if ((mesh.visible !== false) === next) return;

        mesh.visible = next;

        if (this.isSelected(mesh)) {
            if (next) {
                this.highlight(mesh, true);
                if (this.selected === mesh) {
                    this.selectionHelper.setFromObject(mesh);
                    this.selectionHelper.visible = true;
                    if (this.selectedObjects.length === 1 && this.isTransformTool() && !this.vertexEditEnabled) {
                        const mode = this.tool === 'move' ? 'translate' : this.tool;
                        this.transform.setMode(mode);
                        this.transform.attach(mesh);
                    } else {
                        this.transform.detach();
                    }
                }
            } else if (this.selected === mesh) {
                this.clearVertexSelection();
                if (this.vertexEditEnabled) {
                    this.vertexEditEnabled = false;
                    this.renderer.domElement.style.cursor = '';
                }
                this.selectionHelper.visible = false;
                this.transform.detach();
            }
        }

        this.refreshAll();
        this.commit();
        this.toast((next ? 'Pokażono: ' : 'Ukryto: ') + mesh.name, 'ok');
    }

    renameSelected(rawName) {
        const mesh = this.selected;
        if (!mesh) return;
        const oldName = mesh.name;
        const newName = String(rawName ?? '').trim();
        if (!newName) {
            this.toast('Nazwa obiektu nie może być pusta.', 'err');
            this.refreshModifyPanel();
            return;
        }
        if (newName === oldName) {
            this.refreshModifyPanel();
            return;
        }
        if (this.objects.some((o) => o !== mesh && o.name === newName)) {
            this.toast('Obiekt o nazwie „' + newName + '” już istnieje.', 'err');
            this.refreshModifyPanel();
            return;
        }

        mesh.name = newName;
        this.refreshAll();
        this.commit();
        this.toast('Zmieniono nazwę na: ' + newName, 'ok');
    }

    removeObject(mesh, silent = false) {
        if (!mesh) return;
        if (this.isSelected(mesh)) {
            const wasActive = this.selected === mesh;
            this.selectedObjects = this.selectedObjects.filter((o) => o !== mesh);
            this.highlight(mesh, false);
            if (wasActive) {
                this.clearVertexSelection();
                this.selectionHelper.visible = false;
                this.transform.detach();
                const next = this.selectedObjects.length
                    ? this.selectedObjects[this.selectedObjects.length - 1]
                    : null;
                this.selected = next;
                if (next && next.visible !== false) {
                    this.selectionHelper.setFromObject(next);
                    this.selectionHelper.visible = true;
                    if (this.selectedObjects.length === 1 && this.isTransformTool() && !this.vertexEditEnabled) {
                        const mode = this.tool === 'move' ? 'translate' : this.tool;
                        this.transform.setMode(mode);
                        this.transform.attach(next);
                    }
                }
            }
        }

        this.scene.remove(mesh);
        const idx = this.objects.indexOf(mesh);
        if (idx >= 0) this.objects.splice(idx, 1);

        this.removeEdges(mesh);
        if (mesh.material) mesh.material.dispose();
        // Geometria nie jest zwalniana — może być używana przez historię cofania.
        if (!silent) this.refreshAll();
        this.invalidate();
    }

    clearScene(silent = false) {
        this.clearVertexSelection();
        this.removeBackdrop(true);
        this.transform.detach();
        this.selectionHelper.visible = false;
        this.selected = null;
        this.selectedObjects = [];
        this.objects.slice().forEach((o) => this.removeObject(o, true));
        this.objects = [];
        if (!silent) this.refreshAll();
        this.invalidate();
    }

    newScene() {
        const hadObjects = this.objects.length > 0;
        this.clearScene(true);
        this.selected = null;
        this.selectedObjects = [];
        this.counter = 1;
        this.refreshAll();
        this.commit();
        this.setView('persp', { resetTarget: true });
        this.toast(hadObjects ? 'Nowa scena. Ctrl+Z przywróci poprzednią.' : 'Scena już jest pusta.');
    }

    duplicateSelected() {
        const sources = this.selectedObjects.slice();
        if (!sources.length) {
            this.toast('Zaznacz obiekt, który chcesz zduplikować.', 'err');
            return;
        }

        // Kopie powstają w tych samych współrzędnych co oryginały — użytkownik
        // może je od razu przesunąć.
        const copies = sources.map((src) => {
            const copy = this.createMeshObject(src.geometry, src.userData);
            copy.visible = src.visible !== false;
            copy.position.copy(src.position);
            copy.quaternion.copy(src.quaternion);
            copy.scale.copy(src.scale);
            copy.material.color.copy(src.material.color);
            copy.updateMatrixWorld(true);
            this.applyShadingToMesh(copy);
            return copy;
        });

        this.setSelection(copies, copies[copies.length - 1], { silent: true });
        this.refreshAll();
        this.commit();
        if (copies.length === 1) this.toast('Zduplikowano: ' + copies[0].name, 'ok');
        else this.toast('Zduplikowano ' + copies.length + ' obiektów.', 'ok');
    }

    /* ------------------------------------------------------------
       ODŚWIEŻANIE INTERFEJSU
       ------------------------------------------------------------ */
    refreshAll() {
        this.refreshSceneList();
        this.refreshObjectsList();
        this.refreshBooleanUI();
        this.refreshSelectionStats();
        this.refreshModifyPanel();
        this.syncSnapUI();
        this.syncViewUI();
        this.syncShadingUI();
        this.syncBedUI();
        this.syncVpTools();
        this.updateViewportLabel();
        this.updateHistoryButtons();
        this.syncRulerUI();
        this.invalidate();
    }

    refreshSceneList() {
        const list = $('scene-list');
        if (!list) return;
        list.innerHTML = '';

        if (!this.objects.length) {
            const empty = document.createElement('div');
            empty.className = 'list-empty';
            empty.textContent = 'Brak obiektów na scenie.';
            list.appendChild(empty);
            return;
        }

        this.objects.forEach((obj) => {
            const row = document.createElement('div');
            row.className = 'scene-item' + (this.isSelected(obj) ? ' selected' : '');
            row.title = obj.name;

            const dot = document.createElement('span');
            dot.className = 'type-dot';
            dot.style.background = KIND_COLORS[(obj.userData && obj.userData.kind) || 'custom'] || KIND_COLORS.custom;

            const name = document.createElement('span');
            name.className = 'name';
            name.textContent = obj.name;

            const tri = document.createElement('span');
            tri.className = 'tri';
            tri.textContent = formatInt(triCount(obj.geometry));

            row.appendChild(dot);
            row.appendChild(name);
            row.appendChild(tri);
            row.addEventListener('click', (e) => {
                if (e.shiftKey) this.toggleObjectSelection(obj);
                else this.selectObject(obj);
            });
            list.appendChild(row);
        });
    }

    refreshObjectsList() {
        const list = $('objects-list');
        if (!list) return;
        const summary = $('objects-summary');
        const hiddenCount = this.objects.filter((o) => o.visible === false).length;
        const selectedCount = this.selectedObjects.length;

        if (summary) {
            if (!this.objects.length) {
                summary.textContent = 'Brak obiektów';
            } else {
                summary.textContent = 'Na scenie: ' + this.objects.length +
                    (hiddenCount ? ' · ukryte: ' + hiddenCount : '') +
                    (selectedCount > 1 ? ' · wybrane: ' + selectedCount : '');
            }
        }

        list.innerHTML = '';
        if (!this.objects.length) {
            const empty = document.createElement('div');
            empty.className = 'list-empty';
            empty.textContent = 'Brak obiektów na scenie.';
            list.appendChild(empty);
            return;
        }

        this.objects.forEach((obj) => {
            const hidden = obj.visible === false;
            const row = document.createElement('div');
            row.className = 'scene-item object-row' +
                (this.isSelected(obj) ? ' selected' : '') +
                (hidden ? ' is-hidden' : '');
            row.title = obj.name;

            const vis = document.createElement('button');
            vis.type = 'button';
            vis.className = 'row-icon-btn vis-toggle' + (hidden ? ' vis-off' : '');
            vis.title = hidden ? 'Pokaż obiekt w projekcie' : 'Ukryj obiekt w projekcie';
            vis.setAttribute('aria-label', vis.title + ': ' + obj.name);
            vis.setAttribute('aria-pressed', hidden ? 'false' : 'true');
            vis.innerHTML = hidden ? ICON_EYE_OFF : ICON_EYE;
            vis.addEventListener('click', (e) => {
                e.stopPropagation();
                this.setObjectVisible(obj, hidden);
            });

            const dot = document.createElement('span');
            dot.className = 'type-dot';
            dot.style.background = KIND_COLORS[(obj.userData && obj.userData.kind) || 'custom'] || KIND_COLORS.custom;

            const name = document.createElement('span');
            name.className = 'name';
            name.textContent = obj.name;

            const tri = document.createElement('span');
            tri.className = 'tri';
            tri.textContent = formatInt(triCount(obj.geometry));

            const del = document.createElement('button');
            del.type = 'button';
            del.className = 'row-icon-btn row-delete';
            del.title = 'Usuń obiekt';
            del.setAttribute('aria-label', 'Usuń obiekt: ' + obj.name);
            del.innerHTML = ICON_TRASH;
            del.addEventListener('click', (e) => {
                e.stopPropagation();
                this.deleteObject(obj);
            });

            row.appendChild(vis);
            row.appendChild(dot);
            row.appendChild(name);
            row.appendChild(tri);
            row.appendChild(del);
            row.addEventListener('click', (e) => {
                if (e.shiftKey) this.toggleObjectSelection(obj);
                else this.selectObject(obj);
            });
            list.appendChild(row);
        });
    }

    refreshBooleanUI() {
        const label = $('bool-a-name');
        const select = $('bool-b-select');
        const buttons = document.querySelectorAll('[data-bool]');
        if (!label || !select) return;

        label.textContent = this.selected ? this.selected.name : '— brak zaznaczenia —';

        const previous = select.value;
        const others = this.objects.filter((o) => o !== this.selected);
        select.innerHTML = '';

        if (!others.length) {
            const opt = document.createElement('option');
            opt.value = '';
            opt.textContent = this.selected ? '— brak innych obiektów —' : '— najpierw zaznacz obiekt A —';
            select.appendChild(opt);
            select.disabled = true;
        } else {
            select.disabled = false;
            others.forEach((o) => {
                const opt = document.createElement('option');
                opt.value = o.name;
                opt.textContent = o.name;
                select.appendChild(opt);
            });
            if (previous && others.some((o) => o.name === previous)) select.value = previous;
        }

        const disabled = !this.selected || others.length === 0;
        buttons.forEach((b) => { b.disabled = disabled; });
    }

    refreshModifyPanel() {
        const host = $('modify-content');
        if (!host) return;

        this.refreshVertexHandles();

        if (this.selectedObjects.length > 1) {
            this.renderMultiSelectionPanel(host);
            return;
        }

        if (!this.selected) {
            host.innerHTML =
                '<div class="panel-empty">' +
                '<div class="pe-icon"><svg viewBox="0 0 24 24"><path d="M12 2.5 3.5 7.2v9.6L12 21.5l8.5-4.7V7.2z"/><path d="m3.5 7.2 8.5 4.8 8.5-4.8M12 12v9.5"/></svg></div>' +
                '<b>Brak zaznaczenia</b><span>Wybierz obiekt w widoku lub na liście powyżej.</span></div>';
            return;
        }

        const mesh = this.selected;
        const ud = mesh.userData || {};
        const kind = ud.kind || 'custom';
        const params = ud.params || {};
        const label = ud.solidName || KIND_LABELS[kind] || 'Obiekt';
        const badge = ud.category || kind.toUpperCase();
        const tris = triCount(mesh.geometry);
        const defs = this.paramDefsFor(mesh);
        const rot = mesh.rotation;

        let html = '';
        html += '<div class="obj-head"><div style="min-width:0;">' +
            '<div class="obj-name">' + esc(mesh.name) + '</div>' +
            '<div class="obj-meta">' + esc(label) + ' · ' + formatInt(tris) + ' trójkątów</div>' +
            '</div><span class="badge neutral">' + esc(badge) + '</span></div>';

        html += '<div class="section-label">Nazwa</div>';
        html += '<div class="field-row"><label for="obj-name-input">Nazwa obiektu</label>' +
            '<input type="text" id="obj-name-input" class="obj-name-input" maxlength="80" value="' + esc(mesh.name) +
            '" title="Wpisz własną nazwę i naciśnij Enter"></div>';

        html += '<div class="section-label">Transformacja</div>';
        html += '<div class="field-label">Pozycja (mm)</div>';
        html += '<div class="vec-grid">' +
            this.vecField('pos', 'x', mesh.position.x, 1) +
            this.vecField('pos', 'y', mesh.position.y, 1) +
            this.vecField('pos', 'z', mesh.position.z, 1) +
            '</div>';
        html += '<div class="field-label">Obrót (°)</div>';
        html += '<div class="vec-grid">' +
            this.vecField('rot', 'x', deg(rot.x), 5) +
            this.vecField('rot', 'y', deg(rot.y), 5) +
            this.vecField('rot', 'z', deg(rot.z), 5) +
            '</div>';
        html += '<div class="field-label">Skala</div>';
        html += '<div class="vec-grid">' +
            this.vecField('scale', 'x', mesh.scale.x, 0.05) +
            this.vecField('scale', 'y', mesh.scale.y, 0.05) +
            this.vecField('scale', 'z', mesh.scale.z, 0.05) +
            '</div>';

        const dims = this.localDimensions(mesh);
        html += '<div class="field-label">Skalowanie — dodaj / odejmij (mm)</div>';
        html += '<div class="vec-grid">' + ['x', 'y', 'z'].map((axis) =>
            '<div class="vec-field"><span class="axis axis-' + axis + '">' + axis.toUpperCase() + '</span>' +
            '<input class="num" type="number" data-scale-delta="' + axis + '" step="1" value="0" ' +
            'placeholder="±0" title="Dodatnia wartość powiększa, ujemna pomniejsza oś"></div>'
        ).join('') + '</div>';
        html += '<div class="hint" style="margin:4px 0 5px;">Aktualne wymiary: <b>' +
            fmt(dims.x, 1) + ' × ' + fmt(dims.y, 1) + ' × ' + fmt(dims.z, 1) + ' mm</b>. ' +
            'Wpisz dodatnią wartość, aby dodać milimetry, lub ujemną, aby je odjąć.</div>';
        html += '<button class="ui-btn full" data-panel-action="scale-delta">Zastosuj skalowanie</button>';

        const mirrorAxis = ['x', 'y', 'z'].includes(this._mirrorAxis) ? this._mirrorAxis : 'x';
        html += '<div class="section-label">Odbicie lustrzane</div>';
        html += '<div class="field-row"><label for="mirror-axis">Oś odbicia</label>' +
            '<select id="mirror-axis">' +
            ['x', 'y', 'z'].map((axis) =>
                '<option value="' + axis + '"' + (axis === mirrorAxis ? ' selected' : '') + '>' + axis.toUpperCase() + '</option>'
            ).join('') +
            '</select></div>';
        html += '<div class="hint" style="margin:0 0 5px;">Odbicie względem środka obiektu w wybranej osi.</div>';
        html += '<button class="ui-btn full" data-panel-action="mirror">Odbij lustrzanie</button>';

        html += '<div class="section-label">Parametry</div>';
        if (defs.length) {
            defs.forEach((d) => {
                const step = d.step || 1;
                const max = d.max != null ? ' max="' + d.max + '"' : '';
                html += '<div class="field-row"><label>' + esc(d.label) + '</label>' +
                    '<input class="num" type="number" data-param="' + esc(d.key) + '" min="' + d.min +
                    '"' + max + ' step="' + step + '" value="' + fmt(params[d.key], (d.integer || d.key === 'seg') ? 0 : 2) + '"></div>';
            });
        } else {
            html += '<div class="info-box">' +
                (kind === 'csg'
                    ? 'Wynik operacji boolean. Możesz zmieniać położenie, obrót i skalę albo wykonać kolejną operację CSG na innym obiekcie.'
                    : kind === 'import'
                        ? 'Model wczytany z pliku STL. Zachowaj oryginalne proporcje — użyj skali tylko wtedy, gdy znasz jednostki pliku.'
                        : 'Ten obiekt nie ma parametrycznych wymiarów. Edytuj transformację lub użyj narzędzia skalującego.')
                + '</div>';
        }

        if (kind === 'poly') {
            const info = this.profilePlaneInfo(ud.plane || (params && params.plane) || 'xy');
            html += '<div class="info-box">Płaszczyzna szkicu: <b>' + info.label +
                '</b> · wyciągnięcie wzdłuż osi ' + info.normal + '.</div>';
        }
        if (kind === 'revolve') {
            const info = this.profilePlaneInfo(ud.plane || (params && params.plane) || 'xy');
            const ax = this.revolveAxisGlobal(ud.axis || params.axis, ud.plane || params.plane || 'xy').toUpperCase();
            const ang = num(params.angle, num(ud.angle, 360));
            html += '<div class="info-box">Płaszczyzna szkicu: <b>' + info.label +
                '</b> · obrót <b>' + fmt(ang, 0) + '°</b> wokół osi <b>' + ax + '</b>.</div>';
        }
        if (kind === 'solid') {
            html += '<div class="info-box">Bryła własna: <b>' + esc(ud.solidName || ud.solidId || '—') +
                '</b>' + (ud.category ? ' · kategoria <b>' + esc(ud.category) + '</b>' : '') + '.' +
                (ud.description ? '<br>' + esc(ud.description) : '') + '</div>';
        }

        html += '<div class="section-label">Edycja punktów</div>';
        const vcount = this.countUniqueVertices(mesh.geometry);
        const tooMany = vcount > MAX_EDIT_POINTS;
        let pointHint;
        if (tooMany) {
            pointHint = 'Bryła ma <b>' + vcount + '</b> punktów — powyżej limitu ' + MAX_EDIT_POINTS +
                '. Zmniejsz segmentację, aby edytować pojedyncze punkty.';
        } else if (this.vertexEditEnabled) {
            pointHint = this.vertexHintHtml();
        } else {
            pointHint = 'Włącz, aby pokazać <b>' + vcount + '</b> punktów konstrukcyjnych (np. 8 narożników prostopadłościanu).';
        }
        html += '<div class="pointedit">' +
            '<button class="ui-btn full' + (this.vertexEditEnabled ? ' accent' : '') + '" data-panel-action="toggle-points"' +
            (tooMany ? ' disabled' : '') + '>' +
            (this.vertexEditEnabled ? 'Tryb punktów włączony' : 'Edytuj punkty (wierzchołki)') + '</button>' +
            '<div class="pointedit-hint">' + pointHint + '</div></div>';

        html += '<div class="section-label">Materiał</div>';
        html += '<div class="color-row"><input type="color" id="mat-color" value="#' + mesh.material.color.getHexString() + '">' +
            '<span>Kolor powierzchni</span></div>';

        html += '<div class="section-label">Operacje</div>';
        html += '<div class="action-grid">' +
            '<button class="ui-btn" data-panel-action="duplicate">Duplikuj</button>' +
            '<button class="ui-btn" data-panel-action="drop">Na podłoże</button>' +
            '<button class="ui-btn" data-panel-action="center">Wyśrodkuj XY</button>' +
            '<button class="ui-btn danger" data-panel-action="delete">Usuń</button>' +
            '</div>';

        host.innerHTML = html;

        host.querySelectorAll('input[data-group]').forEach((input) => {
            input.addEventListener('change', () => this.applyTransformInputs());
        });
        host.querySelectorAll('input[data-param]').forEach((input) => {
            input.addEventListener('change', () => this.onParamInput(input));
        });
        host.querySelectorAll('input[data-scale-delta]').forEach((input) => {
            input.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    this.applyScaleDelta();
                }
            });
        });
        const mirrorAxisInput = $('mirror-axis');
        if (mirrorAxisInput) {
            mirrorAxisInput.addEventListener('change', () => { this._mirrorAxis = mirrorAxisInput.value; });
        }

        const nameInput = $('obj-name-input');
        if (nameInput) {
            nameInput.addEventListener('change', () => this.renameSelected(nameInput.value));
            nameInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    nameInput.blur();
                } else if (e.key === 'Escape') {
                    nameInput.value = this.selected ? this.selected.name : '';
                    nameInput.blur();
                }
            });
        }

        const color = $('mat-color');
        if (color) {
            color.addEventListener('input', () => {
                if (!this.selected) return;
                this.selected.material.color.set(color.value);
            });
            color.addEventListener('change', () => this.commit());
        }

        this.bindModifyPanelActions(host);
    }

    renderMultiSelectionPanel(host) {
        const list = this.selectedObjects;
        const names = list.map((o) => '<div>• ' + esc(o.name) + '</div>').join('');
        host.innerHTML =
            '<div class="panel-empty" style="padding-bottom:4px;">' +
                '<div class="pe-icon"><svg viewBox="0 0 24 24"><path d="M12 2.5 3.5 7.2v9.6L12 21.5l8.5-4.7V7.2z"/><path d="m3.5 7.2 8.5 4.8 8.5-4.8M12 12v9.5"/></svg></div>' +
                '<b>Zaznaczono ' + list.length + ' obiektów</b>' +
                '<span>Shift + klik dodaje lub usuwa obiekt z zaznaczenia (kliknięcie bez przeciągania).</span>' +
            '</div>' +
            '<div class="section-label">Zaznaczone obiekty</div>' +
            '<div class="hint" style="max-height:96px;overflow:auto;margin-bottom:6px;">' + names + '</div>' +
            '<div class="section-label">Operacje</div>' +
            '<div class="action-grid">' +
                '<button class="ui-btn" data-panel-action="duplicate">Duplikuj zaznaczone</button>' +
                '<button class="ui-btn" data-panel-action="drop-all">Na podłoże</button>' +
                '<button class="ui-btn" data-panel-action="center-all">Wyśrodkuj XY</button>' +
                '<button class="ui-btn danger" data-panel-action="delete">Usuń zaznaczone</button>' +
            '</div>' +
            '<button class="ui-btn full" data-panel-action="clear-selection" style="margin-top:6px;">Odznacz wszystko</button>';
        this.bindModifyPanelActions(host);
    }

    bindModifyPanelActions(host) {
        host.querySelectorAll('[data-panel-action]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const action = btn.dataset.panelAction;
                if (action === 'duplicate') this.duplicateSelected();
                else if (action === 'drop') this.dropSelected();
                else if (action === 'center') this.centerSelected();
                else if (action === 'delete') this.deleteSelected();
                else if (action === 'toggle-points') this.toggleVertexEdit();
                else if (action === 'scale-delta') this.applyScaleDelta();
                else if (action === 'mirror') {
                    const select = $('mirror-axis');
                    this.mirrorSelected(select ? select.value : this._mirrorAxis);
                }
                else if (action === 'clear-selection') this.selectObject(null);
                else if (action === 'drop-all') this.dropSelectedObjects();
                else if (action === 'center-all') this.centerSelectedObjects();
            });
        });
    }

    paramDefsFor(mesh) {
        const ud = mesh.userData || {};
        const p = ud.params || {};
        const segDef = { key: 'seg', label: 'Segmenty (gładkość)', min: 3, max: 256, step: 1 };

        switch (ud.kind) {
            case 'box':
                return [
                    { key: 'w', label: 'Szerokość X (mm)', min: 0.1, step: 1 },
                    { key: 'd', label: 'Głębokość Y (mm)', min: 0.1, step: 1 },
                    { key: 'h', label: 'Wysokość Z (mm)', min: 0.1, step: 1 }
                ];
            case 'cylinder':
                return [
                    { key: 'r', label: 'Promień (mm)', min: 0.1, step: 1 },
                    { key: 'h', label: 'Wysokość Z (mm)', min: 0.1, step: 1 },
                    segDef
                ];
            case 'sphere':
                return [
                    { key: 'r', label: 'Promień (mm)', min: 0.1, step: 1 },
                    segDef
                ];
            case 'cone':
                return [
                    { key: 'r', label: 'Promień podstawy (mm)', min: 0.1, step: 1 },
                    { key: 'h', label: 'Wysokość Z (mm)', min: 0.1, step: 1 },
                    segDef
                ];
            case 'pyramid':
                return [
                    { key: 'r', label: 'Promień podstawy (mm)', min: 0.1, step: 1 },
                    { key: 'h', label: 'Wysokość Z (mm)', min: 0.1, step: 1 }
                ];
            case 'torus':
                return [
                    { key: 'r', label: 'Promień główny (mm)', min: 0.2, step: 1 },
                    { key: 'tube', label: 'Grubość rury (mm)', min: 0.1, step: 0.5 },
                    segDef
                ];
            case 'washer':
                return [
                    { key: 'outer', label: 'Promień zewnętrzny (mm)', min: 0.2, step: 1 },
                    { key: 'inner', label: 'Promień wewnętrzny (mm)', min: 0.1, step: 1 },
                    { key: 'h', label: 'Wysokość Z (mm)', min: 0.1, step: 1 },
                    segDef
                ];
            case 'extrude': {
                const defs = [{ key: 'a', label: this.shapeALabel(p.shape), min: 0.1, step: 1 }];
                if (p.shape === 'rect' || p.shape === 'ring' || p.shape === 'star') {
                    defs.push({ key: 'b', label: this.shapeBLabel(p.shape), min: 0.1, step: 1 });
                }
                defs.push({ key: 'h', label: 'Wysokość Z (mm)', min: 0.1, step: 1 });
                return defs;
            }
            case 'poly':
                return [{ key: 'h', label: 'Grubość wyciągnięcia (mm)', min: 0.1, step: 1 }];
            case 'revolve':
                return [
                    { key: 'angle', label: 'Kąt obrotu (°)', min: 1, max: 360, step: 5 },
                    { key: 'seg', label: 'Segmenty obrotu', min: 8, max: 512, step: 1 }
                ];
            case 'solid':
                return (ud.paramDefs || []).map((def) => ({
                    key: def.key,
                    label: def.label,
                    min: def.min,
                    max: def.max,
                    step: def.step,
                    integer: !!def.integer
                }));
            default:
                return [];
        }
    }

    shapeALabel(shape) {
        const labels = {
            rect: 'Szerokość X (mm)',
            circle: 'Średnica (mm)',
            hex: 'Średnica poprzeczna (mm)',
            oct: 'Średnica poprzeczna (mm)',
            ring: 'Średnica zewnętrzna (mm)',
            star: 'Średnica zewnętrzna (mm)'
        };
        return labels[shape] || 'Wymiar A (mm)';
    }

    shapeBLabel(shape) {
        const labels = {
            rect: 'Głębokość Y (mm)',
            ring: 'Średnica wewnętrzna (mm)',
            star: 'Średnica wewnętrzna (mm)'
        };
        return labels[shape] || 'Wymiar B (mm)';
    }

    vecField(group, axis, value, step) {
        return '<div class="vec-field"><span class="axis axis-' + axis + '">' + axis.toUpperCase() + '</span>' +
            '<input class="num" type="number" data-group="' + group + '" data-axis="' + axis + '" step="' + step + '" value="' + fmt(value, 3) + '"></div>';
    }

    applyTransformInputs() {
        if (!this.selected) return;
        const read = (group, axis, fallback) => {
            const el = document.querySelector('input[data-group="' + group + '"][data-axis="' + axis + '"]');
            return el ? num(el.value, fallback) : fallback;
        };

        const m = this.selected;
        m.position.set(
            read('pos', 'x', m.position.x),
            read('pos', 'y', m.position.y),
            read('pos', 'z', m.position.z)
        );
        m.rotation.set(
            rad(read('rot', 'x', deg(m.rotation.x))),
            rad(read('rot', 'y', deg(m.rotation.y))),
            rad(read('rot', 'z', deg(m.rotation.z)))
        );
        m.scale.set(
            Math.max(0.001, read('scale', 'x', m.scale.x)),
            Math.max(0.001, read('scale', 'y', m.scale.y)),
            Math.max(0.001, read('scale', 'z', m.scale.z))
        );
        m.updateMatrixWorld(true);
        this.updateVertexHandlePositions();

        this.updateLiveUI();
        this.refreshSelectionStats();
        this.commit();
    }

    onParamInput(input) {
        if (!this.selected) return;
        const key = input.dataset.param;
        const def = this.paramDefsFor(this.selected).find((d) => d.key === key);
        if (!def) return;

        let value = num(input.value, num(this.selected.userData.params[key], def.min || 0.1));
        value = clamp(value, def.min != null ? def.min : 0.1, def.max != null ? def.max : 100000);
        if (key === 'seg' || def.integer) value = Math.round(value);

        input.value = fmt(value, (key === 'seg' || def.integer) ? 0 : 2);
        this.selected.userData.params[key] = value;
        if (this.selected.userData.kind === 'revolve' && key === 'angle') {
            this.selected.userData.angle = value;
        }
        this.rebuildSelected();
        this.resetAnalysis();
        this.refreshSelectionStats();
        this.refreshSceneList();
        this.commit();
    }

    rebuildSelected() {
        const mesh = this.selected;
        if (!mesh) return;
        let geometry;
        try {
            geometry = this.buildGeometry(mesh.userData.kind, mesh.userData.params || {}, mesh.userData);
        } catch (err) {
            console.error(err);
            this.toast('Nie udało się odbudować geometrii — sprawdź parametry.', 'err');
            return;
        }
        if (!geometry) return;

        const oldBox = new THREE.Box3().setFromObject(mesh);
        const oldMin = oldBox.isEmpty() ? 0 : oldBox.min.z;
        const keepOnBed = (mesh.userData.kind || '') !== 'revolve';

        this.removeEdges(mesh);
        mesh.geometry = geometry;
        mesh.updateMatrixWorld(true);

        if (keepOnBed) {
            const newBox = new THREE.Box3().setFromObject(mesh);
            const newMin = newBox.isEmpty() ? 0 : newBox.min.z;
            mesh.position.z += oldMin - newMin;
            mesh.updateMatrixWorld(true);
        }

        this.addEdges(mesh);
        this.applyShadingToMesh(mesh);
        this.updateLiveUI();
    }

    /* ------------------------------------------------------------
       POMIARY / STATYSTYKI / WIDOK
       ------------------------------------------------------------ */
    updateLiveUI() {
        const sel = this.selected;
        const list = this.selectedObjects;
        const multi = list.length > 1;
        const setVal = (id, v) => {
            const el = $(id);
            if (el && document.activeElement !== el) el.value = v;
        };

        ['pos-x', 'pos-y', 'pos-z'].forEach((id) => {
            const el = $(id);
            if (el) el.disabled = !sel || multi;
        });

        if (multi) {
            ['pos-x', 'pos-y', 'pos-z'].forEach((id) => setVal(id, ''));
            const box = this.getSceneBounds(list);
            const title = $('dim-title');
            if (title) title.innerHTML = 'Zaznaczenie · <b>' + list.length + ' ob.</b>';
            if (box) {
                const size = box.getSize(new THREE.Vector3());
                this.setText('dim-x', fmt(size.x, 1) + ' mm');
                this.setText('dim-y', fmt(size.y, 1) + ' mm');
                this.setText('dim-z', fmt(size.z, 1) + ' mm');
                this.setText('status-dims', fmt(size.x, 1) + ' × ' + fmt(size.y, 1) + ' × ' + fmt(size.z, 1) + ' mm');
            } else {
                this.setText('dim-x', '—');
                this.setText('dim-y', '—');
                this.setText('dim-z', '—');
                this.setText('status-dims', '—');
            }
            this.setText('dim-vol', formatVolume(this.statVolume));
            this.setText('status-tris', formatInt(this.statTriangles) + ' trójkątów');
        } else if (sel) {
            setVal('pos-x', fmt(sel.position.x, 2));
            setVal('pos-y', fmt(sel.position.y, 2));
            setVal('pos-z', fmt(sel.position.z, 2));

            const box = new THREE.Box3().setFromObject(sel);
            const size = box.getSize(new THREE.Vector3());
            const title = $('dim-title');
            if (title) title.innerHTML = 'Gabaryty · <b>' + esc(sel.name) + '</b>';
            this.setText('dim-x', fmt(size.x, 1) + ' mm');
            this.setText('dim-y', fmt(size.y, 1) + ' mm');
            this.setText('dim-z', fmt(size.z, 1) + ' mm');
            this.setText('dim-vol', formatVolume(this.statVolume));
            this.setText('status-dims', fmt(size.x, 1) + ' × ' + fmt(size.y, 1) + ' × ' + fmt(size.z, 1) + ' mm');
            this.setText('status-tris', formatInt(this.statTriangles) + ' trójkątów');
        } else {
            ['pos-x', 'pos-y', 'pos-z'].forEach((id) => setVal(id, ''));
            const box = this.getSceneBounds();
            const title = $('dim-title');
            if (title) title.textContent = this.objects.length ? 'Scena · ' + this.objects.length + ' ob.' : 'Scena';
            if (box) {
                const size = box.getSize(new THREE.Vector3());
                this.setText('dim-x', fmt(size.x, 1) + ' mm');
                this.setText('dim-y', fmt(size.y, 1) + ' mm');
                this.setText('dim-z', fmt(size.z, 1) + ' mm');
            } else {
                this.setText('dim-x', '—');
                this.setText('dim-y', '—');
                this.setText('dim-z', '—');
            }
            this.setText('dim-vol', '—');
            this.setText('status-dims', '—');
            let total = 0;
            this.objects.forEach((o) => { total += triCount(o.geometry); });
            this.setText('status-tris', formatInt(total) + ' trójkątów');
        }

        this.setText('status-name', multi
            ? 'Wybrane obiekty: ' + list.length
            : (sel ? sel.name : 'Brak zaznaczenia'));
        const statusSel = $('status-selection');
        if (statusSel) statusSel.classList.toggle('has-selection', list.length > 0);

        const hint = $('empty-hint');
        if (hint) hint.classList.toggle('visible', this.objects.length === 0);
        this.invalidate();
    }

    setText(id, text) {
        const el = $(id);
        if (el) el.textContent = text;
    }

    refreshSelectionStats() {
        const list = this.selectedObjects;
        if (list.length > 1) {
            this.statTriangles = 0;
            this.statVolume = 0;
            list.forEach((mesh) => {
                this.statTriangles += triCount(mesh.geometry);
                const vol = this.computeVolume(mesh);
                if (vol != null) this.statVolume += vol;
            });
        } else if (this.selected) {
            this.statTriangles = triCount(this.selected.geometry);
            this.statVolume = this.computeVolume(this.selected);
        } else {
            this.statTriangles = 0;
            this.statVolume = null;
        }
        this.updateLiveUI();
        this.updatePrintStats();
    }

    updatePrintStats() {
        const host = $('print-stats');
        if (!host) return;
        const list = this.selectedObjects;

        if (list.length > 1) {
            const box = this.getSceneBounds(list);
            const size = box ? box.getSize(new THREE.Vector3()) : null;
            const allOnBed = list.every((mesh) => {
                const b = new THREE.Box3().setFromObject(mesh);
                return !b.isEmpty() && Math.abs(b.min.z) < 0.05;
            });
            host.innerHTML =
                '<div class="stat-row"><span class="k">Zaznaczone</span><span class="v">' + list.length + ' ob.</span></div>' +
                '<div class="stat-row"><span class="k">Wymiary razem</span><span class="v">' +
                (size ? fmt(size.x, 1) + ' × ' + fmt(size.y, 1) + ' × ' + fmt(size.z, 1) + ' mm' : '—') + '</span></div>' +
                '<div class="stat-row"><span class="k">Objętość razem</span><span class="v">' + formatVolume(this.statVolume) + '</span></div>' +
                '<div class="stat-row"><span class="k">Trójkąty</span><span class="v">' + formatInt(this.statTriangles) + '</span></div>' +
                '<div class="stat-row"><span class="k">Na podłożu</span><span class="v ' + (allOnBed ? 'ok' : 'bad') + '">' +
                (allOnBed ? 'wszystkie' : 'nie wszystkie') + '</span></div>';
            return;
        }

        if (!this.selected) {
            host.innerHTML = '<div class="hint">Zaznacz obiekt, aby zobaczyć gabaryty, objętość i liczbę trójkątów.</div>';
            return;
        }

        const mesh = this.selected;
        const box = new THREE.Box3().setFromObject(mesh);
        const size = box.getSize(new THREE.Vector3());
        const volume = this.statVolume;
        const onBed = Math.abs(box.min.z) < 0.05;

        host.innerHTML =
            '<div class="stat-row"><span class="k">Wymiary</span><span class="v">' +
            fmt(size.x, 1) + ' × ' + fmt(size.y, 1) + ' × ' + fmt(size.z, 1) + ' mm</span></div>' +
            '<div class="stat-row"><span class="k">Objętość</span><span class="v">' + formatVolume(volume) + '</span></div>' +
            '<div class="stat-row"><span class="k">Trójkąty</span><span class="v">' + formatInt(triCount(mesh.geometry)) + '</span></div>' +
            '<div class="stat-row"><span class="k">Na podłożu</span><span class="v ' + (onBed ? 'ok' : 'bad') + '">' +
            (onBed ? 'tak' : 'nie') + '</span></div>';
    }

    resetAnalysis() {
        const el = $('analysis-result');
        if (el) {
            el.innerHTML = '<div class="hint">Zaznacz obiekt i uruchom analizę, aby sprawdzić, czy model nadaje się do druku 3D.</div>';
        }
    }

    computeVolume(mesh) {
        if (!mesh || !mesh.geometry || !mesh.geometry.attributes || !mesh.geometry.attributes.position) return null;
        if (triCount(mesh.geometry) > MAX_VOLUME_TRIANGLES) return null;

        const g = mesh.geometry;
        const pos = g.attributes.position;
        const idx = g.index;
        mesh.updateMatrixWorld(true);
        const m = mesh.matrixWorld;

        const a = new THREE.Vector3();
        const b = new THREE.Vector3();
        const c = new THREE.Vector3();
        const cross = new THREE.Vector3();
        let volume = 0;

        const count = idx ? idx.count : pos.count;
        for (let i = 0; i + 2 < count; i += 3) {
            const ia = idx ? idx.getX(i) : i;
            const ib = idx ? idx.getX(i + 1) : i + 1;
            const ic = idx ? idx.getX(i + 2) : i + 2;
            a.fromBufferAttribute(pos, ia).applyMatrix4(m);
            b.fromBufferAttribute(pos, ib).applyMatrix4(m);
            c.fromBufferAttribute(pos, ic).applyMatrix4(m);
            cross.crossVectors(b, c);
            volume += a.dot(cross) / 6;
        }

        return Math.abs(volume);
    }

    analyzeGeometry(geometry) {
        const g = geometry;
        if (!g || !g.attributes || !g.attributes.position) {
            return { triangles: 0, boundary: 0, nonManifold: 0, degenerate: 0, watertight: false, empty: true };
        }

        const pos = g.attributes.position;
        const idx = g.index;
        const triangles = triCount(g);
        if (triangles > MAX_ANALYSIS_TRIANGLES) return { tooLarge: true, triangles };

        const ids = new Uint32Array(pos.count);
        const vertexMap = new Map();
        let nextId = 0;

        for (let i = 0; i < pos.count; i++) {
            const x = Math.round(pos.getX(i) * 1000);
            const y = Math.round(pos.getY(i) * 1000);
            const z = Math.round(pos.getZ(i) * 1000);
            const key = x + '|' + y + '|' + z;
            let id = vertexMap.get(key);
            if (id === undefined) {
                id = nextId++;
                vertexMap.set(key, id);
            }
            ids[i] = id;
        }

        const edgeCounts = new Map();
        const addEdge = (u, v) => {
            const key = u < v ? u + '_' + v : v + '_' + u;
            edgeCounts.set(key, (edgeCounts.get(key) || 0) + 1);
        };

        let degenerate = 0;
        const count = idx ? idx.count : pos.count;
        for (let i = 0; i + 2 < count; i += 3) {
            const ia = idx ? idx.getX(i) : i;
            const ib = idx ? idx.getX(i + 1) : i + 1;
            const ic = idx ? idx.getX(i + 2) : i + 2;
            const a = ids[ia];
            const b = ids[ib];
            const c = ids[ic];
            if (a === b || b === c || a === c) {
                degenerate++;
                continue;
            }
            addEdge(a, b);
            addEdge(b, c);
            addEdge(c, a);
        }

        let boundary = 0;
        let nonManifold = 0;
        edgeCounts.forEach((n) => {
            if (n === 1) boundary++;
            else if (n > 2) nonManifold++;
        });

        return {
            triangles,
            boundary,
            nonManifold,
            degenerate,
            watertight: boundary === 0 && nonManifold === 0 && degenerate === 0
        };
    }

    runMeshAnalysis() {
        if (!this.selected) {
            this.toast('Zaznacz obiekt do analizy.', 'err');
            return;
        }

        const host = $('analysis-result');
        if (host) host.innerHTML = '<div class="hint">Analizowanie siatki…</div>';

        const mesh = this.selected;
        setTimeout(() => {
            if (this.selected !== mesh) return;
            try {
                const result = this.analyzeGeometry(mesh.geometry);
                if (result.tooLarge) {
                    host.innerHTML = '<div class="hint">Siatka ma ' + formatInt(result.triangles) +
                        ' trójkątów — jest zbyt duża do szybkiej analizy w przeglądarce. Model prawdopodobnie nadaje się do eksportu, ale sprawdź go w programie do slicowania.</div>';
                    return;
                }
                if (result.empty) {
                    host.innerHTML = '<div class="hint">Siatka nie zawiera trójkątów.</div>';
                    return;
                }

                const badge = result.watertight
                    ? '<span class="badge ok">Szczelna</span>'
                    : '<span class="badge bad">Nieszczelna</span>';

                host.innerHTML =
                    '<div class="analysis-head">' + badge +
                    '<span class="tri-lbl">' + formatInt(result.triangles) + ' trójkątów</span></div>' +
                    '<div class="stat-row"><span class="k">Krawędzie graniczne</span><span class="v' + (result.boundary ? ' bad' : ' ok') + '">' + formatInt(result.boundary) + '</span></div>' +
                    '<div class="stat-row"><span class="k">Krawędzie > 2 ściany</span><span class="v' + (result.nonManifold ? ' bad' : ' ok') + '">' + formatInt(result.nonManifold) + '</span></div>' +
                    '<div class="stat-row"><span class="k">Zdegenerowane trójkąty</span><span class="v' + (result.degenerate ? ' bad' : ' ok') + '">' + formatInt(result.degenerate) + '</span></div>' +
                    '<div class="hint" style="margin-top:6px;">' +
                    (result.watertight
                        ? 'Siatka jest zamknięta i spójna. Przed drukiem sprawdź jeszcze grubość ścian oraz orientację w slicerze.'
                        : 'Siatka ma otwarte lub uszkodzone krawędzie. Napraw ją w programie do edycji siatek lub użyj operacji boolean na bryłach zamkniętych.') +
                    '</div>';
            } catch (err) {
                console.error(err);
                host.innerHTML = '<div class="hint">Nie udało się przeanalizować siatki.</div>';
            }
        }, 40);
    }

    /* ------------------------------------------------------------
       PRECYZYJNE EDYCJE Z PASKÓW
       ------------------------------------------------------------ */
    applyStatusPosition() {
        if (!this.selected) return;
        const m = this.selected;
        m.position.set(
            num($('pos-x').value, m.position.x),
            num($('pos-y').value, m.position.y),
            num($('pos-z').value, m.position.z)
        );
        m.updateMatrixWorld(true);
        this.updateLiveUI();
        this.refreshSelectionStats();
        this.refreshModifyPanel();
        this.commit();
    }

    dropSelected() {
        if (!this.selected) {
            this.toast('Zaznacz obiekt, który ma leżeć na podłożu.', 'err');
            return;
        }
        this.placeOnBed(this.selected);
        this.refreshSelectionStats();
        this.refreshModifyPanel();
        this.commit();
        this.toast('Obiekt ułożony na podłożu (Z = 0).', 'ok');
    }

    centerSelected(commit = true) {
        if (!this.selected) {
            if (commit) this.toast('Zaznacz obiekt do wyśrodkowania.', 'err');
            return;
        }
        const box = new THREE.Box3().setFromObject(this.selected);
        const center = box.getCenter(new THREE.Vector3());
        this.selected.position.x -= center.x;
        this.selected.position.y -= center.y;
        this.selected.updateMatrixWorld(true);
        this.refreshSelectionStats();
        this.refreshModifyPanel();
        this.invalidate();
        if (commit) {
            this.commit();
            this.toast('Obiekt wyśrodkowany w osiach X/Y.', 'ok');
        }
    }

    dropSelectedObjects() {
        const list = this.selectedObjects.slice();
        if (!list.length) {
            this.toast('Zaznacz obiekty, które mają leżeć na podłożu.', 'err');
            return;
        }
        list.forEach((mesh) => this.placeOnBed(mesh));
        this.refreshSelectionStats();
        this.refreshModifyPanel();
        this.commit();
        this.toast('Ułożono na podłożu: ' + list.length + ' obiektów.', 'ok');
    }

    centerSelectedObjects() {
        const list = this.selectedObjects.slice();
        if (!list.length) {
            this.toast('Zaznacz obiekty do wyśrodkowania.', 'err');
            return;
        }
        list.forEach((mesh) => {
            const box = new THREE.Box3().setFromObject(mesh);
            if (box.isEmpty()) return;
            const center = box.getCenter(new THREE.Vector3());
            mesh.position.x -= center.x;
            mesh.position.y -= center.y;
            mesh.updateMatrixWorld(true);
        });
        this.refreshSelectionStats();
        this.refreshModifyPanel();
        this.invalidate();
        this.commit();
        this.toast('Wyśrodkowano obiekty w osiach X/Y: ' + list.length + '.', 'ok');
    }

    applyScaleDelta() {
        const mesh = this.selected;
        if (!mesh) {
            this.toast('Zaznacz obiekt do przeskalowania.', 'err');
            return;
        }

        const axes = ['x', 'y', 'z'];
        const deltas = {};
        let any = false;
        axes.forEach((axis) => {
            const el = document.querySelector('input[data-scale-delta="' + axis + '"]');
            const delta = el ? num(el.value, 0) : 0;
            deltas[axis] = delta;
            if (Math.abs(delta) > 1e-9) any = true;
        });
        if (!any) {
            this.toast('Wpisz dodatnią lub ujemną wartość w milimetrach.', 'err');
            return;
        }

        const dims = this.localDimensions(mesh);
        const factors = { x: 1, y: 1, z: 1 };
        for (const axis of axes) {
            const delta = deltas[axis];
            if (Math.abs(delta) <= 1e-9) continue;
            const current = dims[axis];
            if (current <= 1e-6) {
                this.toast('Nie można zmienić wymiaru osi ' + axis.toUpperCase() + ' — wymiar jest zerowy.', 'err');
                return;
            }
            const target = current + delta;
            if (target <= 0.05) {
                this.toast('Wymiar ' + axis.toUpperCase() + ' po zmianie musi być większy od zera.', 'err');
                return;
            }
            factors[axis] = target / current;
        }

        const oldBox = new THREE.Box3().setFromObject(mesh);
        const oldMinZ = oldBox.isEmpty() ? null : oldBox.min.z;

        mesh.scale.set(
            mesh.scale.x * factors.x,
            mesh.scale.y * factors.y,
            mesh.scale.z * factors.z
        );
        mesh.updateMatrixWorld(true);

        // Zachowaj dotychczasową wysokość spodu (obiekt na podłożu zostaje na nim).
        if (oldMinZ != null) {
            const newBox = new THREE.Box3().setFromObject(mesh);
            if (!newBox.isEmpty()) {
                mesh.position.z += oldMinZ - newBox.min.z;
                mesh.updateMatrixWorld(true);
            }
        }

        const parts = axes
            .filter((axis) => Math.abs(deltas[axis]) > 1e-9)
            .map((axis) => axis.toUpperCase() + ' ' + (deltas[axis] > 0 ? '+' : '') + fmt(deltas[axis], 2));

        this.resetAnalysis();
        this.updateVertexHandlePositions();
        this.refreshSelectionStats();
        this.refreshModifyPanel();
        this.commit();
        this.toast('Skalowano: ' + parts.join(', ') + ' mm.', 'ok');
    }

    localDimensions(mesh) {
        if (!mesh || !mesh.geometry) return new THREE.Vector3();
        const geometry = mesh.geometry;
        if (!geometry.boundingBox) geometry.computeBoundingBox();
        const bb = geometry.boundingBox;
        if (!bb) return new THREE.Vector3();
        return new THREE.Vector3(
            (bb.max.x - bb.min.x) * Math.abs(mesh.scale.x),
            (bb.max.y - bb.min.y) * Math.abs(mesh.scale.y),
            (bb.max.z - bb.min.z) * Math.abs(mesh.scale.z)
        );
    }

    mirrorSelected(axis) {
        const mesh = this.selected;
        if (!mesh) {
            this.toast('Zaznacz obiekt do odbicia lustrzanego.', 'err');
            return;
        }

        const ax = ['x', 'y', 'z'].includes(axis) ? axis : 'x';
        const oldBox = new THREE.Box3().setFromObject(mesh);
        const center = oldBox.isEmpty() ? null : oldBox.getCenter(new THREE.Vector3());

        // Odbicie to ujemna skala na jednej osi. Zachowujemy środek bryły,
        // dzięki czemu obiekt pozostaje w tym samym miejscu (także na podłożu).
        mesh.scale[ax] *= -1;
        mesh.updateMatrixWorld(true);

        if (center) {
            const newBox = new THREE.Box3().setFromObject(mesh);
            if (!newBox.isEmpty()) {
                const newCenter = newBox.getCenter(new THREE.Vector3());
                mesh.position.add(center.sub(newCenter));
                mesh.updateMatrixWorld(true);
            }
        }

        this._mirrorAxis = ax;
        this.resetAnalysis();
        this.refreshSelectionStats();
        this.refreshModifyPanel();
        this.commit();
        this.toast('Odbicie lustrzane w osi ' + ax.toUpperCase() + ': ' + mesh.name, 'ok');
    }

    fitToBed() {
        if (!this.selected) {
            this.toast('Zaznacz obiekt, który ma zostać dopasowany do pola roboczego.', 'err');
            return;
        }

        const bed = this.bed;
        const box = new THREE.Box3().setFromObject(this.selected);
        const size = box.getSize(new THREE.Vector3());
        const margin = 4;
        const sx = size.x > 0 ? (bed.w - margin) / size.x : 1;
        const sy = size.y > 0 ? (bed.d - margin) / size.y : 1;
        const sz = size.z > 0 ? (bed.h - margin) / size.z : 1;
        const factor = Math.min(1, sx, sy, sz);

        if (factor < 1) {
            this.selected.scale.multiplyScalar(factor);
            this.selected.updateMatrixWorld(true);
        }

        this.centerSelected(false);
        this.placeOnBed(this.selected);
        this.refreshSelectionStats();
        this.refreshModifyPanel();
        this.commit();

        if (factor < 1) {
            this.toast('Model przeskalowano do ' + Math.round(factor * 100) + '% pola roboczego.', 'ok');
        } else {
            this.toast('Model mieści się w polu roboczym. Wyśrodkowano i położono na podłożu.', 'ok');
        }
    }

    /* ------------------------------------------------------------
       BOOLEAN CSG
       ------------------------------------------------------------ */
    repairTJunctions(geometry) {
        if (!geometry || !geometry.attributes || !geometry.attributes.position) return geometry;
        if (triCount(geometry) > 20000) return geometry;

        const pos = geometry.attributes.position;
        const index = geometry.index;
        const round = (v) => Math.round(v * 1000);
        const vertexMap = new Map();
        const verts = [];
        const ids = new Uint32Array(pos.count);

        for (let i = 0; i < pos.count; i++) {
            const x = round(pos.getX(i));
            const y = round(pos.getY(i));
            const z = round(pos.getZ(i));
            const key = x + '|' + y + '|' + z;
            let id = vertexMap.get(key);
            if (id === undefined) {
                id = verts.length;
                vertexMap.set(key, id);
                verts.push(new THREE.Vector3(x / 1000, y / 1000, z / 1000));
            }
            ids[i] = id;
        }

        const triangles = [];
        const count = index ? index.count : pos.count;
        for (let i = 0; i + 2 < count; i += 3) {
            const a = ids[index ? index.getX(i) : i];
            const b = ids[index ? index.getX(i + 1) : i + 1];
            const c = ids[index ? index.getX(i + 2) : i + 2];
            if (a !== b && b !== c && c !== a) triangles.push([a, b, c]);
        }
        if (!triangles.length) return geometry;

        const eps2 = 4e-6;
        let changed = false;

        for (let pass = 0; pass < 14; pass++) {
            const edges = new Map();
            const addEdge = (u, v, ti) => {
                const key = u < v ? u + '_' + v : v + '_' + u;
                let list = edges.get(key);
                if (!list) {
                    list = [];
                    edges.set(key, list);
                }
                list.push(ti);
            };

            triangles.forEach((t, ti) => {
                addEdge(t[0], t[1], ti);
                addEdge(t[1], t[2], ti);
                addEdge(t[2], t[0], ti);
            });

            const touched = new Set();
            let splits = 0;

            for (const entry of edges) {
                const list = entry[1];
                if (list.length !== 1) continue;
                const ti = list[0];
                if (touched.has(ti)) continue;

                const tri = triangles[ti];
                const [a, b, c] = tri;
                const parts = entry[0].split('_');
                const e0 = Number(parts[0]);
                const e1 = Number(parts[1]);
                const match = (x, y) => (x === e0 && y === e1) || (x === e1 && y === e0);

                let u = -1;
                let v = -1;
                let d = -1;
                if (match(a, b)) { u = a; v = b; d = c; }
                else if (match(b, c)) { u = b; v = c; d = a; }
                else if (match(c, a)) { u = c; v = a; d = b; }
                if (u < 0) continue;

                const A = verts[u];
                const B = verts[v];
                const abx = B.x - A.x;
                const aby = B.y - A.y;
                const abz = B.z - A.z;
                const len2 = abx * abx + aby * aby + abz * abz;
                if (len2 < 1e-10) continue;

                const pad = 0.002;
                const loX = Math.min(A.x, B.x) - pad;
                const hiX = Math.max(A.x, B.x) + pad;
                const loY = Math.min(A.y, B.y) - pad;
                const hiY = Math.max(A.y, B.y) + pad;
                const loZ = Math.min(A.z, B.z) - pad;
                const hiZ = Math.max(A.z, B.z) + pad;

                let best = -1;
                let bestDist = Infinity;
                let bestT = 0;
                for (let vi = 0; vi < verts.length; vi++) {
                    if (vi === u || vi === v || vi === d) continue;
                    const P = verts[vi];
                    if (P.x < loX || P.x > hiX || P.y < loY || P.y > hiY || P.z < loZ || P.z > hiZ) continue;
                    const px = P.x - A.x;
                    const py = P.y - A.y;
                    const pz = P.z - A.z;
                    const t = (px * abx + py * aby + pz * abz) / len2;
                    if (t <= 1e-6 || t >= 1 - 1e-6) continue;
                    const qx = A.x + abx * t;
                    const qy = A.y + aby * t;
                    const qz = A.z + abz * t;
                    const dx = P.x - qx;
                    const dy = P.y - qy;
                    const dz = P.z - qz;
                    const dist = dx * dx + dy * dy + dz * dz;
                    if (dist <= eps2 && dist < bestDist) {
                        best = vi;
                        bestDist = dist;
                        bestT = t;
                    }
                }

                if (best >= 0) {
                    // Przyciągnij wierzchołek dokładnie na krawędź, aby uniknąć
                    // nieszczelnych trójkątów i "T-junction" po podziale.
                    verts[best].set(A.x + abx * bestT, A.y + aby * bestT, A.z + abz * bestT);
                    triangles[ti] = [u, best, d];
                    triangles.push([best, v, d]);
                    touched.add(ti);
                    splits++;
                    changed = true;
                    if (splits >= 500) break;
                }
            }

            if (!splits) break;
        }

        if (!changed) return geometry;

        const array = new Float32Array(triangles.length * 9);
        triangles.forEach((tri, ti) => {
            const base = ti * 9;
            const a = verts[tri[0]];
            const b = verts[tri[1]];
            const c = verts[tri[2]];
            array[base] = a.x; array[base + 1] = a.y; array[base + 2] = a.z;
            array[base + 3] = b.x; array[base + 4] = b.y; array[base + 5] = b.z;
            array[base + 6] = c.x; array[base + 7] = c.y; array[base + 8] = c.z;
        });

        const result = new THREE.BufferGeometry();
        result.setAttribute('position', new THREE.BufferAttribute(array, 3));
        result.computeVertexNormals();
        return result;
    }

    ensureManifoldEngine() {
        if (this._manifoldPromise) return this._manifoldPromise;
        this._manifoldPromise = (async () => {
            try {
                const mod = await import('manifold-3d');
                const wasm = await mod.default({
                    locateFile: () => new URL('../vendor/manifold-3d/manifold.wasm?v=1797606585094', import.meta.url).href
                });
                wasm.setup();
                this._manifold = wasm;
                return wasm;
            } catch (err) {
                console.warn('Silnik Manifold niedostępny — używam zapasowego CSG.', err);
                this._manifold = null;
                return null;
            }
        })();
        return this._manifoldPromise;
    }

    geometryToManifoldMesh(obj, ManifoldMesh) {
        obj.updateMatrixWorld(true);
        const geo = obj.geometry;
        const pos = geo.attributes.position;
        const index = geo.index;
        const m = obj.matrixWorld.elements;
        const map = new Map();
        const verts = [];
        const remap = new Uint32Array(pos.count);
        const v = new THREE.Vector3();

        for (let i = 0; i < pos.count; i++) {
            const x = pos.getX(i);
            const y = pos.getY(i);
            const z = pos.getZ(i);
            v.set(
                m[0] * x + m[4] * y + m[8] * z + m[12],
                m[1] * x + m[5] * y + m[9] * z + m[13],
                m[2] * x + m[6] * y + m[10] * z + m[14]
            );
            const key = Math.round(v.x * 10000) + '|' + Math.round(v.y * 10000) + '|' + Math.round(v.z * 10000);
            let id = map.get(key);
            if (id === undefined) {
                id = verts.length / 3;
                map.set(key, id);
                verts.push(v.x, v.y, v.z);
            }
            remap[i] = id;
        }

        const triVerts = [];
        const count = index ? index.count : pos.count;
        const mirrored = obj.matrixWorld.determinant() < 0;
        for (let t = 0; t + 2 < count; t += 3) {
            const a = remap[index ? index.getX(t) : t];
            const b = remap[index ? index.getX(t + 1) : t + 1];
            const c = remap[index ? index.getX(t + 2) : t + 2];
            if (a !== b && b !== c && c !== a) {
                // Ujemna skala odwraca kolejność wierzchołków — przywracamy
                // poprawną orientację, aby bryła nie była "na lewą stronę".
                if (mirrored) triVerts.push(a, c, b);
                else triVerts.push(a, b, c);
            }
        }

        return new ManifoldMesh({
            numProp: 3,
            vertProperties: new Float32Array(verts),
            triVerts: new Uint32Array(triVerts)
        });
    }

    manifoldMeshToGeometry(mesh) {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(mesh.vertProperties.slice(), 3));
        geometry.setIndex(new THREE.BufferAttribute(mesh.triVerts.slice(), 1));
        geometry.computeBoundingBox();
        return geometry;
    }

    // Łagodne cieniowanie na krzywiznach, ale ostre krawędzie (smoothing groups).
    // Działa także dla geometrii bez indeksu (np. ExtrudeGeometry), łącząc
    // wierzchołki o tym samym położeniu tylko w obrębie kąta progowego.
    applyCreaseNormals(geometry, angleDeg = 38) {
        if (!geometry || !geometry.attributes || !geometry.attributes.position) return geometry;

        const pos = geometry.attributes.position;
        const index = geometry.index;
        const cornerCount = Math.floor((index ? index.count : pos.count) / 3) * 3;
        const triangles = Math.floor(cornerCount / 3);
        if (!triangles) return geometry;

        const cosT = Math.cos(rad(angleDeg));
        const cornerPos = new Uint32Array(cornerCount);
        const cornerVert = new Int32Array(cornerCount);
        const posToVert = new Int32Array(pos.count).fill(-1);
        const keyToVert = new Map();
        const faceVerts = [];

        for (let c = 0; c < cornerCount; c++) {
            const pi = index ? index.getX(c) : c;
            cornerPos[c] = pi;
            if (posToVert[pi] >= 0) {
                cornerVert[c] = posToVert[pi];
                continue;
            }
            const key = Math.round(pos.getX(pi) * 10000) + '|' +
                Math.round(pos.getY(pi) * 10000) + '|' +
                Math.round(pos.getZ(pi) * 10000);
            let vi = keyToVert.get(key);
            if (vi == null) {
                vi = faceVerts.length;
                keyToVert.set(key, vi);
                faceVerts.push([]);
            }
            posToVert[pi] = vi;
            cornerVert[c] = vi;
        }

        const faceNormals = new Array(triangles);
        const faceValid = new Uint8Array(triangles);
        const fa = new THREE.Vector3();
        const fb = new THREE.Vector3();
        const fc = new THREE.Vector3();
        const ab = new THREE.Vector3();
        const ac = new THREE.Vector3();

        for (let t = 0; t < triangles; t++) {
            const c = t * 3;
            fa.fromBufferAttribute(pos, cornerPos[c]);
            fb.fromBufferAttribute(pos, cornerPos[c + 1]);
            fc.fromBufferAttribute(pos, cornerPos[c + 2]);
            ab.subVectors(fb, fa);
            ac.subVectors(fc, fa);
            const n = new THREE.Vector3().crossVectors(ab, ac);
            if (n.lengthSq() < 1e-16) {
                n.set(0, 0, 1);
            } else {
                n.normalize();
                faceValid[t] = 1;
            }
            faceNormals[t] = n;
            if (!faceValid[t]) continue;
            const v0 = cornerVert[c];
            const v1 = cornerVert[c + 1];
            const v2 = cornerVert[c + 2];
            faceVerts[v0].push(t);
            if (v1 !== v0) faceVerts[v1].push(t);
            if (v2 !== v0 && v2 !== v1) faceVerts[v2].push(t);
        }

        const outPos = new Float32Array(cornerCount * 3);
        const outNor = new Float32Array(cornerCount * 3);
        const acc = new THREE.Vector3();

        for (let t = 0; t < triangles; t++) {
            const fn = faceNormals[t];
            const valid = faceValid[t];
            for (let k = 0; k < 3; k++) {
                const c = t * 3 + k;
                const pi = cornerPos[c];
                const vi = cornerVert[c];
                const list = faceVerts[vi];
                acc.set(0, 0, 0);
                if (valid) {
                    for (let fi = 0; fi < list.length; fi++) {
                        const f = list[fi];
                        if (faceNormals[f].dot(fn) >= cosT) acc.add(faceNormals[f]);
                    }
                    if (acc.lengthSq() < 1e-12) acc.copy(fn);
                } else {
                    for (let fi = 0; fi < list.length; fi++) acc.add(faceNormals[list[fi]]);
                    if (acc.lengthSq() < 1e-12) acc.set(0, 0, 1);
                }
                acc.normalize();
                const o = c * 3;
                outPos[o] = pos.getX(pi);
                outPos[o + 1] = pos.getY(pi);
                outPos[o + 2] = pos.getZ(pi);
                outNor[o] = acc.x;
                outNor[o + 1] = acc.y;
                outNor[o + 2] = acc.z;
            }
        }

        const result = new THREE.BufferGeometry();
        result.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
        result.setAttribute('normal', new THREE.BufferAttribute(outNor, 3));
        result.computeBoundingBox();
        return result;
    }

    async booleanWithManifold(a, b, opType) {
        const wasm = await this.ensureManifoldEngine();
        if (!wasm) return null;

        const { Manifold, Mesh } = wasm;
        let mA = null;
        let mB = null;
        let result = null;
        try {
            const meshA = new Manifold(this.geometryToManifoldMesh(a, Mesh));
            const meshB = new Manifold(this.geometryToManifoldMesh(b, Mesh));
            mA = meshA;
            mB = meshB;
            if (meshA.status() !== 'NoError' || meshB.status() !== 'NoError') return null;

            result = opType === 'subtract'
                ? Manifold.difference(meshA, meshB)
                : opType === 'intersect'
                    ? Manifold.intersection(meshA, meshB)
                    : Manifold.union(meshA, meshB);

            if (!result || result.status() !== 'NoError') return null;
            if (result.numTri && result.numTri() === 0) return null;

            const mesh = result.getMesh();
            return this.manifoldMeshToGeometry(mesh);
        } catch (err) {
            console.warn('Manifold CSG nie powiódł się — używam zapasowego CSG.', err);
            return null;
        } finally {
            try { if (result && result.delete) result.delete(); } catch (e) { /* ignore */ }
            try { if (mA && mA.delete) mA.delete(); } catch (e) { /* ignore */ }
            try { if (mB && mB.delete) mB.delete(); } catch (e) { /* ignore */ }
        }
    }

    flipGeometryWinding(geometry) {
        if (!geometry) return geometry;
        const g = geometry.clone();
        if (g.index) {
            const arr = g.index.array;
            for (let i = 0; i + 2 < arr.length; i += 3) {
                const t = arr[i + 1];
                arr[i + 1] = arr[i + 2];
                arr[i + 2] = t;
            }
            g.index.needsUpdate = true;
        } else {
            for (const name in g.attributes) {
                const attr = g.attributes[name];
                const arr = attr && attr.array;
                if (!arr || attr.isInterleavedBufferAttribute) continue;
                const size = attr.itemSize;
                for (let i = 0; i + 2 < attr.count; i += 3) {
                    const o1 = (i + 1) * size;
                    const o2 = (i + 2) * size;
                    for (let k = 0; k < size; k++) {
                        const t = arr[o1 + k];
                        arr[o1 + k] = arr[o2 + k];
                        arr[o2 + k] = t;
                    }
                }
                attr.needsUpdate = true;
            }
        }
        return g;
    }

    booleanWithBvh(a, b, opType) {
        try {
            a.updateMatrixWorld(true);
            b.updateMatrixWorld(true);

            const geomA = (a.matrixWorld.determinant() < 0
                ? this.flipGeometryWinding(a.geometry)
                : a.geometry.clone()).applyMatrix4(a.matrixWorld);
            const geomB = (b.matrixWorld.determinant() < 0
                ? this.flipGeometryWinding(b.geometry)
                : b.geometry.clone()).applyMatrix4(b.matrixWorld);

            const brushA = new Brush(geomA, new THREE.MeshStandardMaterial());
            const brushB = new Brush(geomB, new THREE.MeshStandardMaterial());

            const evaluator = new Evaluator();
            evaluator.useGroups = false;
            evaluator.consolidateGroups = true;

            let op = ADDITION;
            if (opType === 'subtract') op = SUBTRACTION;
            if (opType === 'intersect') op = INTERSECTION;

            const result = evaluator.evaluate(brushA, brushB, op);
            if (!result || !result.geometry || !result.geometry.attributes.position ||
                result.geometry.attributes.position.count === 0) return null;

            return this.repairTJunctions(result.geometry);
        } catch (err) {
            console.warn('Zapasowe CSG nie powiodło się.', err);
            return null;
        }
    }

    async performBoolean(opType) {
        const a = this.selected;
        const bName = $('bool-b-select').value;
        const b = this.objects.find((o) => o.name === bName);

        if (!a) {
            this.toast('Najpierw zaznacz obiekt główny (A).', 'err');
            return;
        }
        if (!b || b === a) {
            this.toast('Wybierz inny obiekt jako narzędzie (B).', 'err');
            return;
        }
        if (this._booleanBusy) return;

        const opNames = { union: 'Suma', subtract: 'Różnica', intersect: 'Część wspólna' };
        this._booleanBusy = true;

        try {
            this.toast('Obliczanie: ' + (opNames[opType] || 'Boolean') + '…');
            await new Promise((resolve) => setTimeout(resolve, 20));

            let geometry = await this.booleanWithManifold(a, b, opType);
            let engine = 'manifold';
            if (!geometry) {
                geometry = this.booleanWithBvh(a, b, opType);
                engine = 'CSG';
            }

            if (!geometry) {
                this.toast('Wynik jest pusty lub bryły nie są zamknięte. Sprawdź wzajemne położenie obiektów.', 'err');
                return;
            }

            geometry = this.applyCreaseNormals(geometry);
            geometry.computeBoundingBox();
            if (!geometry.boundingBox || geometry.boundingBox.isEmpty()) {
                this.toast('Wynik operacji jest pusty.', 'err');
                return;
            }

            const center = geometry.boundingBox.getCenter(new THREE.Vector3());
            geometry.translate(-center.x, -center.y, -center.z);
            if (!geometry.attributes.normal) geometry.computeVertexNormals();

            this.transform.detach();
            this.removeObject(a, true);
            this.removeObject(b, true);

            const mesh = this.createMeshObject(geometry, { kind: 'csg', params: { op: opType, engine } });
            mesh.position.copy(center);
            mesh.updateMatrixWorld(true);

            this.selectObject(mesh, { silent: true });
            this.refreshAll();
            this.commit();
            this.toast('Wykonano: ' + (opNames[opType] || 'Boolean') + '. Wynik: ' + mesh.name, 'ok');
        } catch (err) {
            console.error(err);
            this.toast('Operacja boolean nie powiodła się. Spróbuj użyć brył zamkniętych i mniej skomplikowanej siatki.', 'err');
        } finally {
            this._booleanBusy = false;
        }
    }

    /* ------------------------------------------------------------
       IMPORT / EKSPORT STL
       ------------------------------------------------------------ */
    async loadSTLGeometry(file) {
        const buffer = await file.arrayBuffer();
        const loader = new STLLoader();
        const geometry = loader.parse(buffer);

        if (!geometry.attributes.position || geometry.attributes.position.count === 0) return null;

        if (!geometry.attributes.normal) geometry.computeVertexNormals();
        geometry.computeBoundingBox();
        const bb = geometry.boundingBox;
        const cx = (bb.min.x + bb.max.x) / 2;
        const cy = (bb.min.y + bb.max.y) / 2;
        geometry.translate(-cx, -cy, -bb.min.z);
        geometry.computeBoundingBox();
        return geometry;
    }

    async importSTLFile(file) {
        try {
            this.toast('Wczytywanie „' + file.name + '”…');
            const geometry = await this.loadSTLGeometry(file);

            if (!geometry) {
                this.toast('Plik STL nie zawiera geometrii.', 'err');
                return;
            }

            const base = file.name.replace(/\.[^.]+$/, '').trim() || 'Model STL';
            const mesh = this.createMeshObject(geometry, {
                kind: 'import',
                params: {},
                source: file.name
            }, base);

            mesh.position.set(0, 0, 0);
            mesh.scale.set(1, 1, 1);
            mesh.quaternion.identity();
            mesh.updateMatrixWorld(true);

            this.selectObject(mesh, { silent: true });
            this.refreshAll();
            this.commit();
            this.setTab('modify');
            this.frameSelection();
            this.toast('Wczytano: ' + file.name + ' (' + formatInt(triCount(geometry)) + ' trójkątów).', 'ok');
        } catch (err) {
            console.error(err);
            this.toast('Nie udało się wczytać pliku STL. Upewnij się, że plik jest poprawny.', 'err');
        }
    }

    async mergeSTLFile(file) {
        try {
            const geometry = await this.loadSTLGeometry(file);
            if (!geometry) {
                this.toast('Plik STL nie zawiera geometrii.', 'err');
                return;
            }

            const base = file.name.replace(/\.[^.]+$/, '').trim() || 'Model STL';
            const mesh = this.createMeshObject(geometry, {
                kind: 'import',
                params: {},
                source: file.name
            }, base);

            mesh.position.set(0, 0, 0);
            mesh.scale.set(1, 1, 1);
            mesh.quaternion.identity();
            mesh.updateMatrixWorld(true);

            this.refreshAll();
            this.commit();
            this.frameSelection([mesh]);
            this.toast('Dołączono STL: ' + file.name + ' (' + formatInt(triCount(geometry)) + ' trójkątów).', 'ok');
        } catch (err) {
            console.error(err);
            this.toast('Nie udało się dołączyć pliku STL. Upewnij się, że plik jest poprawny.', 'err');
        }
    }

    exportSTL(scope = 'auto') {
        let meshes;
        if (scope === 'selected') {
            meshes = this.selectedObjects.slice();
        } else if (scope === 'all') {
            meshes = this.objects.filter((o) => o.visible !== false);
        } else {
            meshes = this.selectedObjects.length
                ? this.selectedObjects.slice()
                : this.objects.filter((o) => o.visible !== false);
        }

        if (!meshes.length) {
            this.toast('Brak obiektów do eksportu.', 'err');
            return;
        }

        try {
            const group = new THREE.Group();
            let totalTris = 0;

            meshes.forEach((mesh) => {
                mesh.updateMatrixWorld(true);
                const geometry = mesh.matrixWorld.determinant() < 0
                    ? this.flipGeometryWinding(mesh.geometry)
                    : mesh.geometry;
                const clone = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
                clone.matrixAutoUpdate = false;
                clone.matrix.copy(mesh.matrixWorld);
                clone.matrixWorld.copy(mesh.matrixWorld);
                group.add(clone);
                totalTris += triCount(mesh.geometry);
            });

            group.updateMatrixWorld(true);

            const exporter = new STLExporter();
            const data = exporter.parse(group, { binary: true });
            const blob = new Blob([data], { type: 'application/octet-stream' });

            const base = meshes.length === 1
                ? meshes[0].name.replace(/[^\w.\-ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]+/g, '_')
                : 'baroque_scena';
            this.downloadBlob(blob, (base || 'model') + '.stl');
            this.toast('Wyeksportowano STL: ' + meshes.length + ' ob. · ' + formatInt(totalTris) + ' trójkątów.', 'ok');
        } catch (err) {
            console.error(err);
            this.toast('Eksport STL nie powiódł się.', 'err');
        }
    }

    /* ------------------------------------------------------------
       ZAPIS / ODCZYT PROJEKTU
       ------------------------------------------------------------ */
    serializeGeometryForProject(geometry) {
        if (!geometry) return null;
        // Kopiujemy do zwykłej BufferGeometry — geometrie parametryczne
        // (BoxGeometry, ExtrudeGeometry itd.) w toJSON() zapisują tylko parametry,
        // a BufferGeometryLoader nie potrafi ich odtworzyć.
        const plain = new THREE.BufferGeometry();
        plain.copy(geometry);
        return plain.toJSON();
    }

    saveProject() {
        try {
            const data = {
                app: '3dBaroque',
                version: 1,
                units: 'mm',
                counter: this.counter,
                objects: this.objects.map((o) => ({
                    name: o.name,
                    geometry: this.serializeGeometryForProject(o.geometry),
                    position: o.position.toArray(),
                    quaternion: o.quaternion.toArray(),
                    scale: o.scale.toArray(),
                    color: o.material.color.getHex(),
                    visible: o.visible !== false,
                    userData: o.userData
                }))
            };
            const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
            this.downloadBlob(blob, '3dbaroque_projekt.json');
            this.toast('Projekt zapisany jako 3dbaroque_projekt.json.', 'ok');
        } catch (err) {
            console.error(err);
            this.toast('Nie udało się zapisać projektu.', 'err');
        }
    }

    parseProjectData(data) {
        if (!data || !Array.isArray(data.objects)) throw new Error('Nieprawidłowy format projektu');
        const loader = new THREE.BufferGeometryLoader();
        const items = [];
        data.objects.forEach((item) => {
            if (!item || !item.geometry) return;
            items.push({ geometry: loader.parse(item.geometry), item });
        });
        return items;
    }

    addProjectItems(items) {
        const added = [];
        items.forEach(({ geometry, item }) => {
            const mesh = this.createMeshObject(geometry, item.userData || { kind: 'custom', params: {} }, item.name || 'Model');
            if (Array.isArray(item.position)) mesh.position.fromArray(item.position);
            if (Array.isArray(item.quaternion)) mesh.quaternion.fromArray(item.quaternion);
            if (Array.isArray(item.scale)) mesh.scale.fromArray(item.scale);
            if (item.color != null) mesh.material.color.setHex(num(item.color, 0x7ea8c6));
            mesh.visible = item.visible !== false;
            mesh.updateMatrixWorld(true);
            added.push(mesh);
        });
        return added;
    }

    async loadProjectFile(file) {
        try {
            const data = JSON.parse(await file.text());
            const items = this.parseProjectData(data);

            this.clearScene(true);
            this.selected = null;
            this.selectedObjects = [];
            this.counter = Math.max(1, Math.round(num(data.counter, 1)));
            this.addProjectItems(items);

            this.refreshAll();
            this.commit();
            this.frameSelection();
            this.setTab('modify');
            this.toast('Wczytano projekt (' + this.objects.length + ' obiektów).', 'ok');
        } catch (err) {
            console.error(err);
            this.toast('Nie udało się wczytać projektu.', 'err');
        }
    }

    async mergeFile(file) {
        const lower = String(file && file.name || '').toLowerCase();
        if (lower.endsWith('.stl')) {
            await this.mergeSTLFile(file);
        } else {
            await this.mergeProjectFile(file);
        }
    }

    async mergeProjectFile(file) {
        try {
            const data = JSON.parse(await file.text());
            const items = this.parseProjectData(data);
            if (!items.length) {
                this.toast('Projekt nie zawiera obiektów do dołączenia.', 'err');
                return;
            }

            // Zachowujemy bieżącą scenę; nowe obiekty dostają unikalne nazwy,
            // jeśli kolidują z już istniejącymi.
            this.counter = Math.max(this.counter, Math.round(num(data.counter, 1)));
            const added = this.addProjectItems(items);
            this.refreshAll();
            this.commit();
            this.frameSelection(added);
            this.toast('Dołączono projekt (' + added.length + ' obiektów).', 'ok');
        } catch (err) {
            console.error(err);
            this.toast('Nie udało się dołączyć projektu.', 'err');
        }
    }

    /* ------------------------------------------------------------
       HISTORIA / COFANIE
       ------------------------------------------------------------ */
    resetHistory() {
        this.history = [this.captureState()];
        this.historyIndex = 0;
        this.updateHistoryButtons();
    }

    captureState() {
        return {
            counter: this.counter,
            selected: this.selected ? this.selected.name : null,
            selectedNames: this.selectedObjects.map((o) => o.name),
            objects: this.objects.map((o) => ({
                name: o.name,
                geometry: o.geometry,
                position: o.position.toArray(),
                quaternion: o.quaternion.toArray(),
                scale: o.scale.toArray(),
                color: o.material.color.getHex(),
                visible: o.visible !== false,
                userData: JSON.parse(JSON.stringify(o.userData || {}))
            }))
        };
    }

    commit() {
        if (this.restoring) return;
        const state = this.captureState();
        this.history = this.history.slice(0, this.historyIndex + 1);
        this.history.push(state);
        if (this.history.length > 60) this.history.shift();
        this.historyIndex = this.history.length - 1;
        this.updateHistoryButtons();
    }

    undo() {
        if (this.historyIndex <= 0) {
            this.toast('Nie ma już czego cofać.');
            return;
        }
        this.historyIndex--;
        this.restoreState(this.history[this.historyIndex]);
        this.toast('Cofnięto zmianę.');
    }

    redo() {
        if (this.historyIndex >= this.history.length - 1) {
            this.toast('Nie ma już czego ponawiać.');
            return;
        }
        this.historyIndex++;
        this.restoreState(this.history[this.historyIndex]);
        this.toast('Ponowiono zmianę.');
    }

    restoreState(state) {
        if (!state) return;
        this.restoring = true;

        this.clearVertexSelection();
        this.transform.detach();
        this.selectionHelper.visible = false;
        this.selectedObjects = [];
        this.selected = null;
        this.objects.slice().forEach((o) => this.removeObject(o, true));
        this.objects = [];
        this.counter = Math.max(1, Math.round(num(state.counter, 1)));

        state.objects.forEach((snap) => {
            if (!snap.geometry) return;
            const mesh = this.createMeshObject(snap.geometry, snap.userData, snap.name);
            if (Array.isArray(snap.position)) mesh.position.fromArray(snap.position);
            if (Array.isArray(snap.quaternion)) mesh.quaternion.fromArray(snap.quaternion);
            if (Array.isArray(snap.scale)) mesh.scale.fromArray(snap.scale);
            mesh.material.color.setHex(num(snap.color, 0x7ea8c6));
            mesh.visible = snap.visible !== false;
            mesh.updateMatrixWorld(true);
        });

        const selectedNames = Array.isArray(state.selectedNames)
            ? state.selectedNames
            : (state.selected ? [state.selected] : []);
        const restored = [];
        selectedNames.forEach((name) => {
            const mesh = this.objects.find((o) => o.name === name);
            if (mesh && !restored.includes(mesh)) restored.push(mesh);
        });
        const active = state.selected
            ? this.objects.find((o) => o.name === state.selected) || null
            : null;
        this.selectedObjects = restored;
        this.selected = active && restored.includes(active)
            ? active
            : (restored.length ? restored[restored.length - 1] : null);

        if (restored.length) {
            restored.forEach((mesh) => this.highlight(mesh, true));
        }

        if (this.selected && this.selected.visible !== false) {
            this.selectionHelper.setFromObject(this.selected);
            this.selectionHelper.visible = true;
            if (restored.length === 1 && this.isTransformTool() && !this.vertexEditEnabled) {
                this.transform.setMode(this.tool === 'move' ? 'translate' : this.tool);
                this.transform.attach(this.selected);
            } else {
                this.transform.detach();
            }
        }

        this.restoring = false;
        this.resetAnalysis();
        this.refreshAll();
    }

    updateHistoryButtons() {
        const undoBtn = $('btn-undo');
        const redoBtn = $('btn-redo');
        if (undoBtn) undoBtn.disabled = this.historyIndex <= 0;
        if (redoBtn) redoBtn.disabled = this.historyIndex >= this.history.length - 1;
    }

    /* ------------------------------------------------------------
       MYSZ / KLAWIATURA
       ------------------------------------------------------------ */
    onPointerDown(e) {
        if (this.tool === 'ruler') return;
        if (this.profileDrawMode) {
            if (e.button === 0 && !e.shiftKey) this.onProfilePointerDown(e);
            return;
        }
        if (e.button !== 0) return;
        this.pointerStart = { x: e.clientX, y: e.clientY };
        this.startedOnGizmo = !!(this.transform && this.transform.axis);
    }

    onPointerUp(e) {
        if (this.tool === 'ruler') return;
        if (this.profileDrawMode) return;
        if (e.button !== 0 || !this.pointerStart) return;
        const moved = Math.hypot(e.clientX - this.pointerStart.x, e.clientY - this.pointerStart.y);
        const onGizmo = this.startedOnGizmo;
        this.pointerStart = null;
        this.startedOnGizmo = false;
        if (moved > 4 || onGizmo) return;
        this.pick(e, !!this._pointerAdditive);
    }

    onDoubleClick(e) {
        if (this.tool === 'ruler') {
            e.preventDefault();
            return;
        }
        if (this.profileDrawMode) {
            if (e.button === 0) {
                const hit = this.pickProfilePoint(e);
                if (hit >= 0) this.toggleProfileSmooth(hit);
            }
            e.preventDefault();
            return;
        }
        if (this.startedOnGizmo || (this.transform && this.transform.axis)) return;
        this.pick(e, !!(e && e.shiftKey));
        if (this.selected) this.frameSelection();
    }

    pick(e, additiveOverride) {
        const rect = this.renderer.domElement.getBoundingClientRect();
        this.mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        this.mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        this.raycaster.setFromCamera(this.mouse, this.activeCamera);
        const visibleObjects = this.objects.filter((o) => o.visible !== false);
        const hits = this.raycaster.intersectObjects(visibleObjects, false);
        const additive = additiveOverride != null ? !!additiveOverride : !!(e && e.shiftKey);
        if (hits.length) {
            if (additive) this.toggleObjectSelection(hits[0].object);
            else this.selectObject(hits[0].object);
        } else if (this.vertexEditEnabled && this.clearVertexSelection()) {
            // W trybie punktów kliknięcie w tło zdejmuje tylko wybór punktu,
            // nie chowając całego obiektu i jego uchwytów.
            this.refreshModifyPanel();
        } else if (!additive) {
            this.selectObject(null);
        }
    }

    onKeyDown(e) {
        const target = e.target;
        const inField = target && target.closest && target.closest('input, textarea, select');

        if (inField) {
            if (e.key === 'Escape') {
                target.blur();
                if ($('backdrop-modal').classList.contains('open')) this.closeBackdropDialog();
            }
            return;
        }

        if ($('help-modal').classList.contains('open')) {
            if (e.key === 'Escape') this.closeHelp();
            return;
        }

        if ($('backdrop-modal').classList.contains('open')) {
            if (e.key === 'Escape') this.closeBackdropDialog();
            return;
        }

        const key = e.key;
        const lower = key.toLowerCase();

        if (e.ctrlKey || e.metaKey) {
            if (lower === 'z') {
                e.preventDefault();
                if (e.shiftKey) this.redo();
                else this.undo();
                return;
            }
            if (lower === 'y') { e.preventDefault(); this.redo(); return; }
            if (lower === 'd') { e.preventDefault(); this.duplicateSelected(); return; }
            if (lower === 's') { e.preventDefault(); this.saveProject(); return; }
            if (lower === 'o') { e.preventDefault(); $('file-project').click(); return; }
            if (lower === 'e') { e.preventDefault(); this.exportSTL('auto'); return; }
            if (lower === 'i') { e.preventDefault(); $('file-stl').click(); return; }
            if (lower === 'n') { e.preventDefault(); this.newScene(); return; }
            return;
        }

        if (this.profileDrawMode) {
            if (key === 'Escape') {
                e.preventDefault();
                this.setProfileDrawing(false);
                return;
            }
            if (key === 'Delete' || key === 'Backspace') {
                e.preventDefault();
                if (this.profileDraft.selected >= 0) this.deleteProfilePoint();
                return;
            }
            if (lower === 'f') {
                e.preventDefault();
                this.fitProfileView();
                return;
            }
        }

        if (key === '?') { e.preventDefault(); this.openHelp(); return; }
        if (key === 'F1') { e.preventDefault(); this.openHelp(); return; }
        if (key === 'Escape') {
            this.closeMenus();
            if (this.tool === 'ruler') {
                this.setTool('select');
                return;
            }
            if (this.vertexEditEnabled && this.clearVertexSelection()) {
                this.refreshModifyPanel();
                return;
            }
            this.selectObject(null);
            return;
        }

        if (lower === 'q') { this.setTool('select'); return; }
        if (lower === 'w') { this.setTool('move'); return; }
        if (lower === 'e') { this.setTool('rotate'); return; }
        if (lower === 'r') { this.setTool('scale'); return; }
        if (lower === 'l') { this.setTool('ruler'); return; }
        if (lower === 'f') { this.frameSelection(); return; }
        if (lower === 'g') { this.setGridVisible(!this.gridGroup.visible); return; }

        if (key === '1') { this.setView('persp'); return; }
        if (key === '2') { this.setView('top'); return; }
        if (key === '3') { this.setView('bottom'); return; }
        if (key === '4') { this.setView('front'); return; }
        if (key === '5') { this.setView('back'); return; }
        if (key === '6') { this.setView('left'); return; }
        if (key === '7') { this.setView('right'); return; }

        if (key === 'Delete' || key === 'Backspace') {
            e.preventDefault();
            this.deleteSelected();
        }
    }

    handleAction(action) {
        switch (action) {
            case 'file-new': this.newScene(); break;
            case 'file-import': $('file-stl').click(); break;
            case 'file-export': this.exportSTL('auto'); break;
            case 'file-save': this.saveProject(); break;
            case 'file-load': $('file-project').click(); break;
            case 'file-merge': $('file-project-merge').click(); break;

            case 'edit-undo': this.undo(); break;
            case 'edit-redo': this.redo(); break;
            case 'edit-duplicate': this.duplicateSelected(); break;
            case 'edit-delete': this.deleteSelected(); break;
            case 'edit-deselect': this.selectObject(null); break;

            case 'view-persp': this.setView('persp'); break;
            case 'view-top': this.setView('top'); break;
            case 'view-bottom': this.setView('bottom'); break;
            case 'view-front': this.setView('front'); break;
            case 'view-back': this.setView('back'); break;
            case 'view-left': this.setView('left'); break;
            case 'view-right': this.setView('right'); break;
            case 'view-fit': this.frameSelection(); break;
            case 'view-grid': this.setGridVisible(!this.gridGroup.visible); break;
            case 'view-bed': this.setBedVisible(!this.bed.visible); break;

            case 'backdrop-image': this.openBackdropDialog(); break;
            case 'backdrop-toggle': this.toggleBackdrop(); break;
            case 'backdrop-remove': this.removeBackdrop(); break;
            case 'shading-edges': this.setShading('edges'); break;
            case 'shading-shaded': this.setShading('shaded'); break;
            case 'shading-wire': this.setShading('wire'); break;

            case 'create-box': this.createSolidById('box'); this.setTab('modify'); break;
            case 'create-cylinder': this.createSolidById('cylinder'); this.setTab('modify'); break;
            case 'create-sphere': this.createSolidById('sphere'); this.setTab('modify'); break;
            case 'create-cone': this.createSolidById('cone'); this.setTab('modify'); break;
            case 'create-torus': this.createSolidById('torus'); this.setTab('modify'); break;
            case 'create-washer': this.createSolidById('washer'); this.setTab('modify'); break;
            case 'tab-create': this.setTab('create'); break;
            case 'tab-create-poly': this.focusProfileEditor(); break;

            case 'help': this.openHelp(); break;
            default:
                if (typeof action === 'string' && action.startsWith('create-solid:')) {
                    this.createSolidById(action.slice('create-solid:'.length));
                    this.setTab('modify');
                }
                break;
        }
    }

    /* ------------------------------------------------------------
       WSKAŹNIK OSI XYZ (obraca się razem z kamerą)
       ------------------------------------------------------------ */
    updateAxisIndicator() {
        const svg = this.axisSvg || (this.axisSvg = $('axis-indicator'));
        const cam = this.activeCamera;
        if (!svg || !cam) return;

        const NS = 'http://www.w3.org/2000/svg';

        if (!this._axisNodes) {
            const defs = [
                { color: '#e0645a', label: 'X', dir: new THREE.Vector3(1, 0, 0), fallback: [1, 0] },
                { color: '#75c283', label: 'Y', dir: new THREE.Vector3(0, 1, 0), fallback: [-0.72, 0.69] },
                { color: '#6da8e8', label: 'Z', dir: new THREE.Vector3(0, 0, 1), fallback: [0, -1] }
            ];

            svg.textContent = '';

            const dot = document.createElementNS(NS, 'circle');
            dot.setAttribute('cx', '40');
            dot.setAttribute('cy', '42');
            dot.setAttribute('r', '2.1');
            dot.setAttribute('fill', '#d9dee4');
            svg.appendChild(dot);

            this._axisNodes = defs.map((def) => {
                const line = document.createElementNS(NS, 'line');
                line.setAttribute('stroke', def.color);
                line.setAttribute('stroke-width', '2');
                line.setAttribute('stroke-linecap', 'round');
                svg.appendChild(line);

                // Pierścień dla osi skierowanej prosto w kamerę (rzut degeneruje się do punktu).
                const ring = document.createElementNS(NS, 'circle');
                ring.setAttribute('cx', '40');
                ring.setAttribute('cy', '42');
                ring.setAttribute('r', '3.6');
                ring.setAttribute('fill', 'none');
                ring.setAttribute('stroke', def.color);
                ring.setAttribute('stroke-width', '1.5');
                ring.style.display = 'none';
                svg.appendChild(ring);

                const text = document.createElementNS(NS, 'text');
                text.setAttribute('fill', def.color);
                text.setAttribute('font-size', '9');
                text.setAttribute('font-family', 'monospace');
                text.setAttribute('font-weight', '700');
                text.setAttribute('text-anchor', 'middle');
                text.setAttribute('paint-order', 'stroke');
                text.setAttribute('stroke', '#14171a');
                text.setAttribute('stroke-width', '1.8');
                text.setAttribute('stroke-linejoin', 'round');
                text.textContent = def.label;
                svg.appendChild(text);

                return { def, line, ring, text };
            });

            this._axisInv = new THREE.Quaternion();
            this._axisVec = new THREE.Vector3();
        }

        // Wskaźnik osi zależy wyłącznie od orientacji kamery — pomiń zapisy DOM,
        // gdy kamera się nie obróciła (np. przeciąganie obiektu).
        const q = cam.quaternion;
        const camKey = cam.uuid + '|' + q.x.toFixed(5) + '|' + q.y.toFixed(5) + '|' +
            q.z.toFixed(5) + '|' + q.w.toFixed(5);
        if (camKey === this._axisCamKey) return;
        this._axisCamKey = camKey;

        const cx = 40, cy = 42, R = 23;
        this._axisInv.copy(cam.quaternion).invert();

        for (const node of this._axisNodes) {
            const def = node.def;
            this._axisVec.copy(def.dir).applyQuaternion(this._axisInv);

            // Współrzędne ekranu: X w prawo, Y w górę (SVG ma Y w dół).
            let ux = this._axisVec.x;
            let uy = -this._axisVec.y;
            const len = Math.hypot(ux, uy);
            const collapsed = len < 0.12;

            // Osie skierowane od kamery (lokalne z < 0) rysujemy wygaszone — są "z tyłu".
            const away = this._axisVec.z < 0;
            const alpha = away ? '0.42' : '1';
            node.line.setAttribute('opacity', alpha);
            node.text.setAttribute('opacity', alpha);

            if (collapsed) {
                node.line.style.display = 'none';
                node.ring.style.display = '';
                node.ring.setAttribute('opacity', alpha);
                // Etykieta obok pierścienia, w stałym kierunku dla danej osi.
                const fx = def.fallback[0], fy = def.fallback[1];
                node.text.setAttribute('x', (cx + fx * 13).toFixed(2));
                node.text.setAttribute('y', (cy + fy * 13 + 2.8).toFixed(2));
                continue;
            }

            ux /= len;
            uy /= len;
            const tipX = cx + ux * R;
            const tipY = cy + uy * R;

            node.line.style.display = '';
            node.ring.style.display = 'none';
            node.line.setAttribute('x1', cx);
            node.line.setAttribute('y1', cy);
            node.line.setAttribute('x2', tipX.toFixed(2));
            node.line.setAttribute('y2', tipY.toFixed(2));

            // Etykieta tuż za końcem osi, z lekkim dociskiem do krawędzi.
            const lx = Math.min(74, Math.max(6, tipX + ux * 7));
            const ly = Math.min(76, Math.max(10, tipY + uy * 7 + 2.8));
            node.text.setAttribute('x', lx.toFixed(2));
            node.text.setAttribute('y', ly.toFixed(2));
        }
    }

    /* ------------------------------------------------------------
       PĘTLA RENDEROWANIA
       ------------------------------------------------------------ */
    // Renderowanie na żądanie (on-demand): zamiast pętli 60 fps rysujemy tylko
    // wtedy, gdy coś się zmieniło — ruch kamery, zaznaczenie, narzędzie, UI.
    // Dzięki temu bezczynna aplikacja nie obciąża CPU/GPU.
    invalidate() {
        if (this._frameRequested) return;
        this._frameRequested = true;
        requestAnimationFrame(() => this.renderFrame());
    }

    renderFrame() {
        this._frameRequested = false;
        if (this.orbit) this.orbit.update();
        // Rozszerz siatkę, gdy widok oddala się poza jej obecny zasięg.
        if (this.gridGroup) {
            const extent = this.gridExtentForCamera();
            if (extent !== this._gridExtent) this.rebuildGrid(this.snapSize);
        }
        if (this.vertexHandles && this.vertexHandles.visible) this.updateVertexHandlePositions();
        this.updateAxisIndicator();
        if (this.selected && this.selectionHelper.visible) {
            this.selectionHelper.update();
        }
        const hasRulerVisual = this.rulerPoints && (
            !!this.rulerPoints[0] ||
            !!(this.rulerPreviewGroup && this.rulerPreviewGroup.visible)
        );
        if (this.rulerGroup && hasRulerVisual) {
            this.updateRulerMarkerScales();
            this.updateRulerLabel();
        }
        this.renderer.render(this.scene, this.activeCamera);
    }
}

window.app = new BaroqueApp();
