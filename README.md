# 3dBaroque

**3dBaroque** to przeglądarkowy modeler CAD inspirowany wyglądem 3D Studio Max 3.1, przygotowany z myślą o projektowaniu modeli do druku 3D. Aplikacja działa w całości lokalnie — nie wymaga połączenia z internetem ani żadnego procesu budowania.

![Zrzut ekranu 3dBaroque](3dBaroque.jpg)

## Funkcje

- **Modelowanie brył** — prostopadłościan, walec, kula, stożek, torus i pierścień.
- **Bryły definiowane w JSON** — wszystkie bryły, także podstawowe, mają parametry i kategorie i są wczytywane przy starcie.
- **Kształty 2D** — rysowanie profilu na siatce oraz wyciąganie go w bryłę.
- **Operacje boolean** — suma, różnica i część wspólna, z obsługą silnika Manifold (WASM) i zapasowym CSG.
- **Transformacje** — przesuwanie, obrót i skalowanie z przyciąganiem do siatki, uchwytami i polem numerycznym.
- **Skalowanie w milimetrach** — w zakładce **Modyfikuj** można dodać lub odjąć milimetry osobno na każdej osi X/Y/Z (np. `+5` powiększa, `−2` pomniejsza), z zachowaniem kontaktu obiektu z podłożem.
- **Odbicie lustrzane** — w zakładce **Modyfikuj** wybierz oś X/Y/Z i kliknij **Odbij lustrzanie**; obiekt zostaje w tym samym miejscu (zachowany środek i podłoże), a operację można cofnąć.
- **Lista obiektów** — zakładka **Obiekty** pozwala zaznaczać, ukrywać/pokazywać oraz usuwać obiekty z projektu; w zakładce **Modyfikuj** można nadać obiektowi własną nazwę.
- **Wielokrotne zaznaczanie** — `Shift` + kliknięcie (bez przeciągania) dodaje obiekt do zaznaczenia lub go z niego usuwa, także na listach w panelu. Zaznaczone obiekty można razem usunąć, zduplikować, ułożyć na podłożu, wyśrodkować lub wyeksportować. `Shift` + przeciągnięcie nadal obraca widok.
- **Edycja punktów bryły** — kliknięcie wierzchołka pokazuje gizmo z osiami X/Y/Z (jak przy przesuwaniu obiektu), więc punkt można przesuwać wzdłuż wybranej osi lub swobodnie.
- **Import i eksport STL** — praca w milimetrach, bez zmiany skali, z podglądem orientacji na polu roboczym drukarki.
- **Analiza siatki** — sprawdzanie szczelności, liczby trójkątów, otwartych krawędzi i zdegenerowanych ścian przed eksportem.
- **Zapis projektu** — pliki `.json` / `.baroque` z pełnym stanem sceny, w tym widocznością i nazwami obiektów. Opcja **Plik → Dołącz projekt / STL…** dodaje obiekty z pliku JSON lub siatkę z pliku STL do bieżącej sceny bez jej kasowania (kolizje nazw są rozwiązywane automatycznie przez dodanie sufiksu).
- **Widoki i cieniowanie** — perspektywa, rzuty ortograficzne, siatka, wireframe oraz cieniowanie z krawędziami.
- **Linijka (pomiar)** — odległość między dwoma punktami, wybieranymi na siatce rzutu lub w przestrzeni perspektywy, z możliwością korekty punktów.
- **Obraz tła (JPG)** — rysunek techniczny kładziony na siatce `XY`/`XZ`/`YZ`, skalowany do wymiarów w milimetrach, jako pomoc przy modelowaniu.
- **Renderowanie na żądanie** — widok odświeża się tylko przy zmianach (ruch kamery, edycja, interfejs), więc bezczynna karta nie obciąża CPU ani GPU.
- **Pusta scena na start** — po uruchomieniu nie jest wczytywana żadna bryła ani plik STL; obiekty dodajesz z panelu **Twórz** lub przez import. Gdy scena jest pusta, wyświetlana jest podpowiedź z szybkimi akcjami.
- **Cofanie i ponawianie** zmian, duplikowanie obiektów (kopia pojawia się w tych samych współrzędnych co oryginał), skróty klawiszowe.

## Wymagania

- Nowoczesna przeglądarka z obsługą WebGL i ES Modules (Chrome, Edge, Firefox, Safari).
- Do uruchomienia potrzebny jest lokalny serwer HTTP — moduły ES nie działają poprawnie z protokołu `file://`.

## Uruchomienie

W katalogu projektu:

```bash
python3 -m http.server 8000
```

Następnie otwórz w przeglądarce:

```
http://localhost:8000/3dBaroque.html
```

Możesz też użyć dowolnego innego serwera statycznego (np. `npx serve`, rozszerzenia *Live Server* w VS Code itp.).

## Tryb offline

Wszystkie biblioteki i zasoby są dołączone do repozytorium w katalogu `vendor/`. Po pierwszym pobraniu projektu aplikacja nie wykonuje żadnych żądań do internetu.

Wykorzystane biblioteki:

| Biblioteka | Wersja | Licencja |
| --- | --- | --- |
| [three.js](https://threejs.org/) | 0.160.0 | MIT |
| [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh) | 0.7.3 | MIT |
| [three-bvh-csg](https://github.com/gkjohnson/three-bvh-csg) | 0.0.16 | MIT |
| [manifold-3d](https://github.com/elalish/manifold) | 3.1.0 | Apache-2.0 |

## Struktura projektu

```
.
├── 3dBaroque.html          # dokument aplikacji (markup + importmap)
├── 3dBaroque.jpg           # zrzut ekranu do README
├── css/
│   └── 3dBaroque.css       # style interfejsu
├── js/
│   ├── app.js              # logika aplikacji (moduł ES)
│   └── boot.js             # obsługa błędów startowych
├── solids/
│   ├── index.json          # lista plików brył
│   ├── podstawowe/         # prostopadłościan, walec, kula, stożek, torus, pierścień
│   ├── ramki/
│   ├── elementy-ozdobne/   # przykładowe bryły i kategorie
│   └── sruby-i-nakretki/   # śruby M3 i nakrętki sześciokątne (narzędzia do bool)
├── vendor/
│   ├── three/              # three.js + używane addony
│   ├── three-bvh-csg/
│   ├── three-mesh-bvh/
│   └── manifold-3d/        # manifold.js + manifold.wasm
└── README.md
```

## Bryły definiowane w JSON

Wszystkie bryły — także podstawowe — leżą w katalogu `solids/`. Aplikacja wczytuje je przy starcie na podstawie listy `solids/index.json`:

```json
{
  "files": [
    "podstawowe/prostopadloscian.json",
    "podstawowe/walec.json",
    "ramki/ramka-prosta.json"
  ]
}
```

Bryły podstawowe są w `solids/podstawowe/`. Można je edytować jak każdą inną definicję — zmiana parametrów domyślnych albo geometrii w pliku zmienia bryłę pojawiającą się w panelu.

Katalog `solids/sruby-i-nakretki/` zawiera śruby M3×10 i M3×20 z łbem cylindrycznym, nakrętkę sześciokątną M3 oraz ich złożenia. Służą do wycinania miejsca operacjami bool: gwint jest uproszczony do walca, a wymiary zewnętrzne są powiększone o parametr `luz` (domyślnie 0,25 mm).

Każdy plik opisuje jedną bryłę. Kategoria jest polem w pliku bryły — nowe kategorie tworzą się automatycznie. Kolejność kategorii w panelu odpowiada kolejności pierwszego wystąpienia w `index.json`, a kolejność brył w kategorii można ustawić polem `order`.

Po dodaniu lub zmianie plików JSON odśwież stronę — bryły są wczytywane przy starcie aplikacji. Nowy plik trzeba dopisać do `solids/index.json` (przeglądarka nie potrafi sama odczytać zawartości katalogu).

### Format bryły

```json
{
  "id": "ramka-prosta",
  "name": "Ramka prosta",
  "category": "Ramki",
  "description": "Krótki opis widoczny w podpowiedzi.",
  "color": "#8fb8c8",
  "icon": "<path d=\\"M12 2.5 3.5 7.2v9.6L12 21.5l8.5-4.7V7.2z\\"/><path d=\\"m3.5 7.2 8.5 4.8 8.5-4.8M12 12v9.5\\"/>",
  "order": 10,
  "params": [
    {
      "key": "szerokosc",
      "label": "Szerokość X (mm)",
      "default": 80,
      "min": 5,
      "max": 500,
      "step": 1
    },
    {
      "key": "scianka",
      "label": "Grubość ścianki (mm)",
      "default": 6,
      "min": 0.5,
      "max": 100,
      "step": 0.5
    }
  ],
  "geometry": {
    "type": "csg",
    "operation": "subtract",
    "a": {
      "type": "box",
      "w": "szerokosc",
      "d": 60,
      "h": 18,
      "position": [0, 0, 9]
    },
    "b": {
      "type": "box",
      "w": "max(0.1, szerokosc - 2 * scianka)",
      "d": "60 - 2 * scianka",
      "h": 20,
      "position": [0, 0, 9]
    }
  }
}
```

Pola `id` i `geometry` są wymagane. `name` domyślnie przyjmuje wartość `id`, `params` może być pominięte, a `category` domyślnie przyjmuje wartość `Własne`. Kolor domyślny to `#8fb8c8`. Pole `icon` (opcjonalne) przyjmuje wnętrze znacznika SVG (`viewBox="0 0 24 24"`) używanego na przycisku bryły. Jednostki są w milimetrach, oś **Z** jest skierowana do góry.

Menu **Twórz → Bryły** oraz panel boczny generują się z tych samych definicji, więc każda bryła z JSON jest dostępna w obu miejscach.

### Parametry

Każdy parametr ma:

| Pole | Znaczenie |
| --- | --- |
| `key` | nazwa używana w wyrażeniach (litery, cyfry, `_`) |
| `label` | etykieta pola w panelu |
| `default` | wartość domyślna |
| `min`, `max` | zakres dopuszczalnych wartości |
| `step` | krok pola liczbowego |
| `integer` | `true`, jeśli wartość ma być całkowita |

Wymiary i położenia mogą być liczbami albo wyrażeniami w postaci tekstu, np. `"szerokosc / 2"`, `"max(0.5, scianka * 0.75)"`, `"promien * cos(pi / 4)"`. Obsługiwane są operatory `+ - * / % ^`, nawiasy, stałe `pi` i `e` oraz funkcje: `abs`, `sqrt`, `cbrt`, `sin`, `cos`, `tan`, `asin`, `acos`, `atan`, `atan2`, `floor`, `ceil`, `round`, `min`, `max`, `pow`, `clamp`. Kąty funkcji trygonometrycznych są w radianach.

### Typy geometrii

Bryła może być pojedynczą bryłą prostą albo receptą CSG. Dostępne typy węzłów:

| Typ | Najważniejsze pola |
| --- | --- |
| `box` | `w`, `d`, `h` |
| `cylinder` | `r`, `h`, `seg` |
| `sphere` | `r`, `seg` |
| `cone` | `r`, `h`, `seg` |
| `pyramid` | `r`, `h` |
| `torus` | `r`, `tube`, `seg` |
| `washer` | `outer`, `inner`, `h`, `seg` |
| `extrude` | `shape` (`rect`, `circle`, `hex`, `oct`, `ring`, `star`), `a`, `b`, `h`, `bevel` |
| `poly` | `points` (tablica `[x, y]`), `h`, `plane` (`xy`, `xz`, `yz`) |
| `revolve` | `points`, `angle`, `seg`, `axis`, `plane` |

Każdy węzeł może mieć dodatkowo:

- `position` — przesunięcie `[x, y, z]` w mm,
- `rotation` — obrót `[x, y, z]` w stopniach,
- `scale` — skalę `[x, y, z]`.

Operacje CSG definiuje węzeł `type: "csg"`:

```json
{
  "type": "csg",
  "operation": "subtract",
  "a": { "type": "box", "w": 80, "d": 60, "h": 18 },
  "b": { "type": "cylinder", "r": 12, "h": 20, "position": [0, 0, 9] }
}
```

`operation` może przyjmować `union`, `subtract` lub `intersect`. Zamiast `a`/`b` można użyć listy `children`; wtedy każdy element jest łączony z dotychczasowym wynikiem operacją dziecka (`operation`) lub operacją węzła nadrzędnego:

```json
{
  "type": "csg",
  "operation": "union",
  "children": [
    { "type": "cylinder", "r": 20, "h": 30 },
    { "type": "torus", "r": 20, "tube": 3, "position": [0, 0, 15] },
    { "operation": "subtract", "shape": { "type": "cylinder", "r": 8, "h": 40 } }
  ]
}
```

Błędy wczytywania pojedynczego pliku są raportowane w konsoli przeglądarki, ale nie blokują startu aplikacji ani pozostałych brył.

## Wersjonowanie plików (cache busting)

Odwołania do lokalnych plików CSS, JS oraz bibliotek mają dopisany parametr `?v=1797606585094`. Dzięki temu po zmianie kodu przeglądarka pobiera świeżą wersję zamiast kopii z cache.

Przy aktualizacji projektu zmień tę wartość na aktualny znacznik czasu (np. `date +%s%3N`). Występuje ona w:

- `3dBaroque.html` — odwołania do CSS, `js/boot.js`, `js/app.js` oraz mapowania importów,
- `js/app.js` — adres pliku `manifold.wasm`.

## Podstawowe skróty

| Skrót | Działanie |
| --- | --- |
| `Ctrl+N` | Nowa scena |
| `Ctrl+I` / `Ctrl+E` | Import / eksport STL |
| `Ctrl+S` / `Ctrl+O` | Zapis / wczytanie projektu |
| `Ctrl+Z` / `Ctrl+Shift+Z` | Cofnij / ponów |
| `Ctrl+D` | Duplikuj obiekt |
| `Delete` | Usuń obiekt |
| `Q` / `W` / `E` / `R` | Zaznacz / przesuń / obróć / skaluj |
| `L` | Linijka — pomiar odległości |
| `1`–`7` | Widoki (perspektywa i rzuty) |
| `F` | Dopasuj widok do obiektu |
| `G` | Pokaż / ukryj siatkę |
| `?` | Pomoc i skróty |

## Linijka (pomiar)

Narzędzie **Linijka** (przycisk na pasku narzędzi lub klawisz `L`) mierzy odległość między dwoma punktami.

- W **rzutach ortograficznych** (góra, dół, przód, tył, lewo, prawo) punkty są umieszczane na płaszczyźnie wyświetlanej siatki (`XY`, `XZ` lub `YZ`) i przyciągane do jej kroku, gdy snap jest włączony.
- W **perspektywie** punkty są wybierane w przestrzeni 3D — na powierzchni modelu, a przy braku trafienia na siatce/płaszczyźnie roboczej.
- Gotowy pomiar można skorygować, przeciągając punkt **A** lub **B**. W rzucie ortograficznym przeciąganie odbywa się po płaszczyźnie siatki i zachowuje odległość punktu od tej płaszczyzny.
- Zmiana widoku lub narzędzia **nie usuwa** pomiaru. Usuwa go wyłącznie przycisk **Kasuj wynik** na pasku linijki.
- Wynik (odległość oraz przyrosty `ΔX`, `ΔY`, `ΔZ`) jest widoczny na pasku u dołu widoku i jako etykieta przy odcinku.

## Obraz tła (rysunek JPG)

Menu **Widok → Obraz tła (JPG)…** otwiera okno, w którym można wczytać rysunek z dysku i położyć go na wybranej płaszczyźnie siatki. Funkcja służy do modelowania „z rysunku” — obraz jest tylko pomocą wizualną.

- **Płaszczyzna:** `XY` (góra/dół), `XZ` (przód/tył) lub `YZ` (lewa/prawa).
- **Rozmiar:** szerokość i wysokość w milimetrach (domyślnie `120 × 90 mm`). Przy zaznaczonej opcji **Zachowaj proporcje obrazu** druga wartość wylicza się automatycznie z proporcji pliku; odznaczenie pozwala rozciągnąć obraz niezależnie w obu osiach.
- **Dopasowanie:** przesunięcie poziome i pionowe względem środka siatki oraz krycie (`5–100 %`).
- **Podgląd i skala:** okno pokazuje podgląd pliku oraz rzeczywistą skalę w `mm/px`, co ułatwia trafienie w wymiary rysunku.
- Po dodaniu obraz jest widoczny jako wskaźnik **Obraz tła** w lewym górnym rogu widoku — kliknięcie otwiera ustawienia, a `×` usuwa obraz. Menu **Widok** zawiera też pozycje **Ukryj/Pokaż obraz tła** oraz **Usuń obraz tła**.
- Obraz nie jest liczony jako obiekt sceny: nie da się go zaznaczyć, nie przeszkadza w pomiarach linijką, edycji punktów ani operacjach boolean, nie trafia do eksportu STL i nie jest zapisywany w pliku projektu (znika przy nowej scenie lub wczytaniu projektu).

## Edycja punktów bryły

W panelu **Modyfikuj** przycisk **Edytuj punkty (wierzchołki)** pokazuje pomarańczowe uchwyty w miejscach narożników i innych wierzchołków bryły.

- **Kliknięcie** punktu zaznacza go (biały uchwyt) i pokazuje gizmo z **osiami X/Y/Z** — takie samo jak przy przesuwaniu całego obiektu. Przeciągnięcie strzałki przesuwa punkt tylko wzdłuż wybranej osi.
- **Przeciągnięcie** punktu (bez klikania strzałki) przesuwa go swobodnie po płaszczyźnie zwróconej do kamery.
- Snap działa w obu trybach — gdy jest włączony, przesunięcia są przyciągane do kroku siatki.
- `Esc` lub kliknięcie w tło zdejmuje wybór punktu, nie zmieniając zaznaczenia całego obiektu.
- Po przesunięciu punktu bryła staje się bryłą własną (`custom`) — jej pierwotne parametry przestają obowiązywać, ale zmianę można cofnąć skrótem `Ctrl+Z`.

## Przepływ pracy

1. Utwórz bryłę lub narysuj profil 2D.
2. Dopracuj wymiary i położenie w panelu po prawej.
3. Połącz obiekty operacją boolean.
4. Sprawdź model w **Analizie siatki**.
5. Wyeksportuj STL i wydrukuj w ulubionej slicerce.

Świat pracuje w milimetrach, a oś **Z** jest skierowana do góry — zgodnie z orientacją modeli do druku 3D.
