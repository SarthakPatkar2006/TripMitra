# 🌍 TripMitra – AI-Powered Smart Travel Planning Platform

<div align="center">

> **Plan Smarter. Travel Better. Optimize Every Journey.**

![React](https://img.shields.io/badge/React-19-61DAFB?logo=react)
![Node.js](https://img.shields.io/badge/Node.js-Express-339933?logo=node.js)
![MongoDB](https://img.shields.io/badge/MongoDB-Database-47A248?logo=mongodb)
![Python](https://img.shields.io/badge/Python-FastAPI-3776AB?logo=python)
![Redis](https://img.shields.io/badge/Redis-Cache-DC382D?logo=redis)
![License](https://img.shields.io/badge/License-MIT-blue)

</div>

---

## 📖 Overview

TripMitra is a full-stack intelligent travel planning platform that generates optimized multi-day itineraries based on destination, budget, travel preferences, trip duration, and travel pace.

The platform combines geospatial services, graph-based optimization algorithms, Redis caching, and interactive maps to produce efficient travel plans while minimizing travel distance and balancing daily schedules.

---

## ✨ Features

### 🧳 Smart Trip Planning
- Personalized trip generation
- Multi-day itinerary creation
- Budget-aware travel planning
- Travel pace customization
- Day-wise itinerary optimization
- Individual day regeneration

### 🗺️ Intelligent Route Optimization
Custom Python optimization engine:
- Weighted Travel Graph
- Capacity-Aware Geographic Partitioning
- Nearest Neighbor Route Construction
- 2-Opt Route Optimization
- Constraint-Based Scheduling
- Minimum-Cost Insertion Repair
- Travel Time Estimation
- Distance Optimization

### 📍 Intelligent Place Discovery
- Geoapify Places API integration
- Nearby attraction discovery
- Duplicate place removal
- Geographic normalization
- Popular landmark prioritization
- Automatic provider fallback
- Redis recommendation caching

**Supported Trip Categories:** Historical, Adventure, Nature, Beach, Religious, Wildlife, Food, Romantic, Family, Luxury, Solo

### 🗺️ Interactive Maps
- Leaflet interactive maps
- Optimized travel routes
- Day-wise visualization
- Custom attraction markers
- Automatic map bounds fitting
- Route legends

### 👥 Group Trip Management
- Email invitations
- Shared itineraries
- Collaborative trip planning
- Member management

### 🔐 Authentication & Security
- JWT Authentication
- Secure password hashing (bcrypt)
- Protected API routes
- Refresh Token Authentication
- Role-based authorization

---

## 🛠️ Tech Stack

**Frontend:** React.js, Vite, React Router, Axios, Leaflet, CSS3

**Backend:** Node.js, Express.js, MongoDB, Mongoose, JWT, Redis, Nodemailer

**Optimization Engine:** Python, FastAPI, NetworkX, NumPy

**Maps & Location Services:** Geoapify Places API, Nominatim Geocoding, OpenStreetMap, OSRM Routing Engine

---

## 🧠 System Architecture

```text
                     React Frontend
                            │
                            ▼
                    Express.js Backend
                            │
          ┌─────────────────┼─────────────────┐
          ▼                 ▼                 ▼
      MongoDB          Redis Cache      Python Trip Engine
                                                 │
                                                 ▼
                                     Place Retrieval Service
                                                 │
                                                 ▼
                                     Weighted Travel Graph
                                                 │
                                                 ▼
                          Capacity-Aware Geographic Partitioning
                                                 │
                                                 ▼
                             Nearest Neighbor Route Construction
                                                 │
                                                 ▼
                                   2-Opt Route Optimization
                                                 │
                                                 ▼
                              Constraint-Based Schedule Generator
                                                 │
                                                 ▼
                               Minimum-Cost Insertion Repair
                                                 │
                                                 ▼
                                   Interactive Leaflet Maps
```

---

## ⚙️ Optimization Pipeline

1. **Weighted Travel Graph** — Constructs a weighted graph where attractions are nodes and edge weights correspond to travel distance.
2. **Capacity-Aware Geographic Partitioning** — Groups attractions into balanced day-wise clusters, considering geographic proximity, daily capacity, travel efficiency, and balanced workload.
3. **Nearest Neighbor Route Construction** — Generates an initial visiting order for each travel day.
4. **2-Opt Route Optimization** — Improves routes by minimizing total travel distance and eliminating inefficient path crossings.
5. **Constraint-Based Scheduling** — Schedules attractions while respecting opening hours, visit duration, travel time, and daily time constraints.
6. **Minimum-Cost Insertion Repair** — Inserts remaining attractions into the itinerary while minimizing additional travel cost.

---

## 📈 Performance Optimizations
- Redis caching with 24-hour TTL
- Duplicate attraction elimination
- Parallel place retrieval
- Automatic provider fallback
- Geographic normalization for better cache reuse
- Efficient graph-based itinerary optimization

---

## 📂 Project Structure

```text
TripMitra
│
├── Frontend
│   ├── Components
│   ├── Pages
│   ├── Context
│   ├── Services
│   ├── Assets
│   └── Utils
│
├── Backend
│   ├── Controllers
│   ├── Middleware
│   ├── Models
│   ├── Routes
│   ├── Services
│   ├── Config
│   ├── Utils
│   └── trip_engine
│
├── screenshots
│
└── README.md
```

---

## 🚀 Installation

### 1. Clone Repository
```bash
git clone https://github.com/<your-username>/TripMitra.git
cd TripMitra
```

### 2. Frontend Setup
```bash
cd Frontend
npm install
npm run dev
```

### 3. Backend Setup
```bash
cd Backend
npm install
npm run dev
```

### 4. Python Optimization Engine
```bash
cd Backend/trip_engine
python -m venv venv
# Windows
venv\Scripts\activate
# Linux/macOS
source venv/bin/activate
pip install -r requirements.txt
uvicorn main:app --reload
```

---

## 🔑 Environment Variables

Create a `.env` file inside the **Backend** directory:

```env
PORT=
MONGO_URI=
JWT_SECRET=
JWT_REFRESH_SECRET=
CLIENT_URL=
EMAIL_USER=
EMAIL_PASS=
GEOAPIFY_API_KEY=
REDIS_URL=
```

---

## 📸 Screenshots

![Home](screenshots/home.png)
![Planner](screenshots/planner.png)
![Dashboard](screenshots/dashboard.png)

---

## 🔮 Future Enhancements
- AI-powered recommendation engine using LLMs
- Weather-aware itinerary optimization
- Live traffic-aware routing
- Hotel recommendation system
- Expense tracking
- Offline itinerary support
- Calendar synchronization
- Mobile application
- AI travel assistant

---

## 👨‍💻 Author

**Sarthak Patkar**
B.Tech Computer Science & Artificial Intelligence
Vishwakarma Institute of Technology, Pune

---

## ⭐ Why TripMitra?

TripMitra demonstrates the design and implementation of a scalable full-stack travel planning platform by integrating geospatial services, graph algorithms, caching, route optimization, and modern web technologies to generate efficient and personalized multi-day travel itineraries. The project emphasizes algorithmic optimization, clean system architecture, and real-world software engineering practices while delivering an intuitive travel planning experience.

---

**If you found this project helpful, consider giving it a star on GitHub!**
