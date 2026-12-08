---
marp: true
paginate: true
title: MOL Bubi hálózatelemző és készletmonitor
---

# MOL Bubi hálózatelemző és készletmonitor

Valós idejű és visszamenőleges elemzés a budapesti közbringa-hálózatról

FastAPI · PostgreSQL · React · Leaflet · Docker

---

## A probléma

- A MOL Bubi nyilvános GBFS-feedje csak a **pillanatnyi** állapotot mutatja
- Nem látszik belőle:
  - mikor és hol ürülnek ki vagy telnek meg az állomások
  - mennyire használják a hálózatot napszak és hét napja szerint
  - merre áramlanak a kerékpárok, hová kellene áthelyezni őket

**Cél:** az állapot folyamatos gyűjtése, és ebből érthető, megbízható elemzések

---

## Architektúra

```text
MOL Bubi GBFS-feed
        │  percenként
        ▼
GBFS-gyűjtő (APScheduler) ──► PostgreSQL
                                  │
                                  ▼
                        FastAPI REST API
                                  │  /api proxy (Vite)
                                  ▼
            React kliens: térképek, grafikonok, jelentések
```

- Három konténer egy `docker compose` fájlban: frontend, backend, postgres

---

## Adatgyűjtés

- A backend **percenként** letölti a feedeket: állomásadatok, állomásállapot,
  szabad kerékpárok, járműtípusok
- Egy lekérés = egy tranzakció, egy **snapshot** minden állomásról
- Ismétlődő feed-időbélyeg esetén nincs duplikált sor (elsődleges kulcs)
- Fő táblák:
  - `stations`: törzsadatok (név, cím, koordináta, kapacitás)
  - `station_status`: idősor (kerékpárok, szabad dokkolók, állapot)
  - `network_activity`: előre számolt hálózati forgalom snapshotonként

---

## Áttekintés: a hálózat egy pillantásra

- **Összesítő kártyák** élő adatból: állomások, kerékpárok, szabad dokkolók,
  üres és tele állomások száma
- **Állomástérkép** színkóddal: normál / kevés kerékpár / üres / tele
- Keresés név szerint, szűrés állapotra
- Kattintásra kiválasztható állomás

![Áttekintés nézet](screenshots/overview.png)

---

## Állomás részletei

- Aktuális kerékpár- és dokkolószám, kapacitás, telítettség
- **Idősor** az elmúlt időszakról
- **Napi átlagos kihasználtság**: időarányosan súlyozott telítettség (%)
- **Események hét napja és napszak szerint**: mikor szokott az állomás
  kiürülni vagy megtelni (7 × 8-as rács)

![Állomás részletei](screenshots/station.png)

---

## Idősor

- Kerékpárok és szabad dokkolók egy grafikonon, kapacitásvonallal
- Időtartomány: 3 óra / 6 óra / 24 óra / összes elérhető adat
- **Adathiány kezelése:** 10 percnél hosszabb kimaradásnál a vonal megszakad,
  a sáv „Nincs adat” feliratot kap
- Figyelmeztetés, ha az utolsó adat 15 percnél régebbi

![Idősor nézet](screenshots/timeline.png)

---

## Kihasználtság

- **Mérőszám:** átlagos kölcsönzés óránként (dokkolóból elvitt kerékpárok)
- Napszak (3 órás sávok) és hét napja szerint, az utolsó 28 nap adataiból
- Állomásonként vagy a **teljes hálózatra**

![Kihasználtság nézet](screenshots/usage.png)

---

## Hőtérkép: üres és tele események

- **Esemény** = az állomás kiürül vagy megtelik az előző méréshez képest
- Időszak: 24 óra / 7 nap / 30 nap
- Szűrés: üres és tele / csak üres / csak tele
- Az intenzitás a legaktívabb állomáshoz viszonyított

![Hőtérkép nézet](screenshots/heatmap.png)

---

## Forgalom: nettó áramlás

- **Nettó áramlás** = kerékpárszám az időszak végén mínusz az elején
  - pozitív: oda gyűlnek a kerékpárok
  - negatív: onnan fogynak el
- Térkép: zöld = gyarapodó, piros = fogyó, méret = a változás nagysága
- Rangsor: 5 legtöbb érkező és 5 legtöbb távozó állomás
- Időszak: 24 óra / 7 nap

![Forgalom nézet](screenshots/flows.png)

---

## Jelentések: áthelyezési javaslatok

Azok az állomások, amelyek az idő nagy részében üresek vagy tele vannak:

| Típus | Jelentés | Teendő |
|---|---|---|
| `supply` | gyakran üres | kerékpárt kell odavinni |
| `remove` | gyakran tele | kerékpárt kell elvinni |
| `both` | mindkettő | mindkét irányban figyelni kell |

- A jellemző napszak, amikor a probléma a leggyakoribb
- **Javasolt mozgatás:** hány kerékpárt kell most vinni vagy hozni, hogy az
  állomás a működő dokkolók felére álljon

![Áthelyezési javaslatok](screenshots/reports.png)

---

## Fejlesztés és üzemeltetés

- `docker compose up` indítja a teljes rendszert
- **CI (GitHub Actions)**, minden pull requestre, a `master`-re és naponta:
  1. compose-fájl ellenőrzése, image-ek buildelése
  2. a teljes stack indítása
  3. smoke-test: backend API és frontend válaszol

---

# Köszönjük a figyelmet!

Kérdések?
