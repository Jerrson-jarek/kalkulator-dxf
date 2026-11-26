# Kalkulator cięcia laserowego z pliku DXF: demo

Klient wgrywa rysunek DXF, wybiera materiał, grubość blachy i ilość, a kalkulator od razu pokazuje podgląd detalu i orientacyjną cenę. Plik jest liczony w przeglądarce i nigdzie nie jest wysyłany. Czysty JavaScript, bez frameworka i bez zależności, więc da się go wstawić na dowolną stronę (WordPress, statyczny HTML).

## Co liczy

- **Długość cięcia**: suma wszystkich konturów (linie, łuki, okręgi, polilinie z łukami, elipsy, splajny NURBS, bloki INSERT z obrotem, skalą i tablicami)
- **Wpalenia**: jedno na każdy kontur, z podziałem na obrys zewnętrzny i otwory
- **Wymiary, pole i masa detalu**: pole liczone dokładnie (z poprawką za łuki), otwory odejmowane, wyspy w otworach liczone jako osobne detale
- **Czas maszyny**: długość / prędkość cięcia + wpalenia × czas wpalenia (tabela dla każdego materiału i grubości)
- **Cena**: czas × stawka godzinowa lasera + materiał (prostokąt opisany na detalu z odstępem) + przygotowanie programu, rabaty ilościowe, minimalna wartość zamówienia, netto i brutto
- **Materiał powierzony**: przełącznik, który zeruje materiał i zostawia samo cięcie
- **Rozkład na arkuszu** (domyślnie 3000×1500): uproszczona siatka z obrotem o 90°, podgląd z zaznaczoną ilością z zamówienia, wykorzystanie arkusza i liczba arkuszy. To nie jest nesting: program maszyny ułoży detale ciaśniej

## Wpalenie

Trzy tryby, z porównaniem ceny i materiału pod przełącznikiem:

- **Na krawędzi, bez dojazdów** (domyślny, tak jak w założeniach zlecenia): wpalenie bezpośrednio w linii konturu, detale stoją najciaśniej.
- **Dojazd tylko w otworach**: obrys nadal wpalany na krawędzi, bez nacięcia z zewnątrz; otwory mają dojazd od środka, który leży w odpadzie, więc arkusz zużywa się tak samo.
- **Dojazd wszędzie**: w otworach od środka, przy obrysie z zewnątrz, więc odstęp między detalami rośnie o długość dojazdu.

## Kontrola pliku

- łączy osobne linie i łuki w zamknięte kontury (tolerancja 0,05 mm), a otwarte kontury zaznacza na czerwono
- usuwa zdublowane, nałożone linie (inaczej cięcie byłoby liczone podwójnie)
- ostrzega przed otworami mniejszymi niż grubość blachy i zaznacza je na rysunku
- ostrzega, gdy detal nie mieści się na arkuszu
- pomija napisy, wymiary, kreskowanie i obszar wydruku (z podpowiedzią, że tekst do wycięcia trzeba zamienić na krzywe)
- jednostki: odczyt z pliku ($INSUNITS: mm, cm, m, cale) albo wybór ręczny
- warstwy: warstwy pomocnicze rozpoznane po nazwie (gięcie, wymiary, opisy, ramka, osie) są domyślnie wyłączone z komunikatem; każdą warstwę można włączyć lub wyłączyć ręcznie
- czytelne komunikaty dla DWG, binarnego DXF i uszkodzonych plików

## Panel firmy

„Cennik (panel firmy)”: stawka lasera, przygotowanie, minimum, VAT, odstęp detali, dojazd, format arkusza, rabaty, materiały (cena za kg, gęstość) i tabela grubości (prędkość cięcia, czas wpalenia). Eksport i import cennika w JSON. W demie cennik zapisuje się w przeglądarce, a stawki są przykładowe.

## Uruchomienie

- podgląd: `node serve.mjs` i otwórz http://localhost:5181 (`?sample=kolnierz-200.dxf` od razu wczytuje przykład)
- testy: `node --test tests/calc.test.mjs` (19 testów: długości i pola liczone wzorem, łączenie konturów, bulge, bloki, OCS, splajn, elipsa, jednostki, wycena, tryby wpalenia, materiał powierzony, rozkład na arkuszu, warstwy pomocnicze)
- przykładowe pliki: `node tools/make-samples.mjs` (proste ASCII DXF w formacie R12)
