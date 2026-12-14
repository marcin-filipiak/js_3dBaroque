# 3dBaroque

**3dBaroque** to przeglądarkowy modeler CAD inspirowany wyglądem 3D Studio Max 3.1, przygotowany z myślą o projektowaniu modeli do druku 3D. Aplikacja działa w całości lokalnie — nie wymaga połączenia z internetem ani żadnego procesu budowania.

![Zrzut ekranu 3dBaroque](3dBaroque.jpg)

## Funkcje

- **Modelowanie brył** — prostopadłościan, walec, kula, stożek, torus i pierścień.
- **Kształty 2D** — rysowanie profilu na siatce oraz wyciąganie go w bryłę.
- **Operacje boolean** — suma, różnica i część wspólna, z obsługą silnika Manifold (WASM) i zapasowym CSG.
- **Transformacje** — przesuwanie, obrót i skalowanie z przyciąganiem do siatki, uchwytami i polem numerycznym.
- **Import i eksport STL** — praca w milimetrach, bez zmiany skali, z podglądem orientacji na polu roboczym drukarki.
- **Analiza siatki** — sprawdzanie szczelności, liczby trójkątów, otwartych krawędzi i zdegenerowanych ścian przed eksportem.
- **Zapis projektu** — pliki `.json` / `.baroque` z pełnym stanem sceny.
- **Widoki i cieniowanie** — perspektywa, rzuty ortograficzne, siatka, wireframe oraz cieniowanie z krawędziami.
- **Cofanie i ponawianie** zmian, duplikowanie obiektów, skróty klawiszowe.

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
├── vendor/
│   ├── three/              # three.js + używane addony
│   ├── three-bvh-csg/
│   ├── three-mesh-bvh/
│   └── manifold-3d/        # manifold.js + manifold.wasm
└── README.md
```

## Wersjonowanie plików (cache busting)

Odwołania do lokalnych plików CSS, JS oraz bibliotek mają dopisany parametr `?v=1797230155575`. Dzięki temu po zmianie kodu przeglądarka pobiera świeżą wersję zamiast kopii z cache.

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
| `1`–`7` | Widoki (perspektywa i rzuty) |
| `F` | Dopasuj widok do obiektu |
| `G` | Pokaż / ukryj siatkę |
| `?` | Pomoc i skróty |

## Przepływ pracy

1. Utwórz bryłę lub narysuj profil 2D.
2. Dopracuj wymiary i położenie w panelu po prawej.
3. Połącz obiekty operacją boolean.
4. Sprawdź model w **Analizie siatki**.
5. Wyeksportuj STL i wydrukuj w ulubionej slicerce.

Świat pracuje w milimetrach, a oś **Z** jest skierowana do góry — zgodnie z orientacją modeli do druku 3D.
