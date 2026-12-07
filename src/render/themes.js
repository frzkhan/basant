// How each location looks: time of day, light, city palette and what's on the horizon.
// Keys match the server's location ids (server/locations.js). Landmarks are generic shapes, not replicas.

export const THEMES = {
  // Lahore, Walled City: golden afternoon over dense brick-and-sandstone havelis, domes and minarets in the haze.
  lahore: {
    seed: 7,
    sky: { top: '#2f6fc4', middle: '#86bdf0', horizon: '#ffcf9a', sun: '#fff4d6' },
    sunDir: [-0.75, 0.32, -0.58],
    fog: { color: '#ffcf9a', near: 280, far: 1100 },
    hemi: { sky: '#cfe4ff', ground: '#b8875a', intensity: 2.1 },
    sunLight: { color: '#ffd9a8', intensity: 2.6 },
    exposure: 1.05,
    ground: '#b98d64',
    walls: ['#e9c98f', '#f2b880', '#e08a68', '#f4e6cc', '#d9a46c', '#c98670', '#efdcb8', '#a9cbd0', '#e9b8a6', '#d3ad83', '#f0d27a', '#b8d4b0'],
    trees: ['#6f9a4a', '#5c8a45'],
    treeChance: 0.12,
    heightScale: 1,
    litWindows: 0.07,
    tanks: 0.35,
    clouds: { count: 16, color: '#ffffff', opacity: 0.8 },
    skyline: 'domes',
    skylineColor: '#e4bf98',
  },

  // Karachi, Sea View beach: fliers on the sand at dusk, the sun setting into the Arabian Sea,
  // the city's lit high-rises on the headland to the left.
  karachi: {
    seed: 33,
    stand: 'beach',
    sky: { top: '#2d2b62', middle: '#c65a7e', horizon: '#ff9c4c', sun: '#ffd27a' },
    sunDir: [0.3, 0.06, -0.95],
    fog: { color: '#d9786a', near: 300, far: 1400 },
    hemi: { sky: '#c9a0c8', ground: '#8a6a5a', intensity: 1.9 },
    sunLight: { color: '#ff9e5e', intensity: 2.2 },
    exposure: 1.0,
    ground: '#ecd2a4',
    seaColor: '#3d4f86',
    walls: ['#f4efe6', '#d8d4e0', '#e8e2d8', '#b8c0d0', '#f0e8e0', '#2ec4b6', '#ff9f1c', '#a8b4c8', '#ffffff'],
    trees: ['#4f7a3a', '#3f6a35'],
    treeChance: 0,
    heightScale: 1,
    litWindows: 0.4,
    tanks: 0.3,
    clouds: { count: 10, color: '#ffb4a0', opacity: 0.75 },
    skyline: 'none',
    skylineColor: '#5a3c5e',
  },

  // Rawalpindi: cool misty morning, pastel sky, whitewashed and pale-blue houses, hills faint in the haze.
  rawalpindi: {
    seed: 21,
    sky: { top: '#5a78b8', middle: '#c4b4d8', horizon: '#ffc4a6', sun: '#fff1e0' },
    sunDir: [0.85, 0.12, -0.5],
    fog: { color: '#e9cfc4', near: 200, far: 1000 },
    hemi: { sky: '#e8def6', ground: '#9a8c7c', intensity: 2.0 },
    sunLight: { color: '#ffc8a0', intensity: 2.1 },
    exposure: 1.1,
    ground: '#9a9078',
    walls: ['#f4efe6', '#e8e2d8', '#b9d3e0', '#9fc1d6', '#f2c6c2', '#f5e1a8', '#d8e8d0', '#e6d3c0', '#ffffff', '#c8d6e8'],
    trees: ['#6a9a5a', '#4f8a50'],
    treeChance: 0.16,
    heightScale: 0.85,
    litWindows: 0.12,
    tanks: 0.35,
    clouds: { count: 22, color: '#ffe6ea', opacity: 0.7 },
    skyline: 'hills',
    skylineColor: '#7f9a86',
    hills: [[-800, 0.35, 9, 50, 50], [-950, 0.55, 7, 70, 60]], // the Margallas far off in the morning haze
  },

  // Islamabad, F-9 Park: fliers on open lawns ringed by tall trees, a clear bright afternoon,
  // the forested Margalla Hills close behind.
  islamabad: {
    seed: 83,
    stand: 'park',
    sky: { top: '#2a66c0', middle: '#8cc2f0', horizon: '#dcebf0', sun: '#fffbe8' },
    sunDir: [-0.6, 0.45, -0.66],
    fog: { color: '#d6e4e6', near: 380, far: 1500 },
    hemi: { sky: '#d8ecff', ground: '#6a8a4a', intensity: 2.2 },
    sunLight: { color: '#fff0d0', intensity: 2.7 },
    exposure: 1.0,
    ground: '#7fa858',
    walls: ['#f4efe6', '#e8e2d8', '#d8d4cc'],
    trees: ['#4f7f3a', '#3d6e33'],
    treeChance: 0,
    heightScale: 1,
    litWindows: 0.05,
    tanks: 0,
    clouds: { count: 18, color: '#ffffff', opacity: 0.85 },
    skyline: 'hills',
    skylineColor: '#3f6a3a',
    hills: [[-560, 0, 10, 110, 70], [-700, 0.2, 8, 150, 80]],
  },

  // Multan: late-afternoon dust haze, terracotta brick, turquoise-tiled shrine domes on the horizon.
  multan: {
    seed: 59,
    sky: { top: '#4a74a8', middle: '#b8b49a', horizon: '#e8b880', sun: '#fff0c8' },
    sunDir: [-0.55, 0.22, -0.8],
    fog: { color: '#dcb488', near: 220, far: 1100 },
    hemi: { sky: '#e6dcc0', ground: '#a0704a', intensity: 2.0 },
    sunLight: { color: '#ffcf90', intensity: 2.5 },
    exposure: 1.05,
    ground: '#b08058',
    walls: ['#b8643e', '#c8784e', '#a85a38', '#d89468', '#e0b48a', '#c98a5e', '#9e5534', '#e8c8a0'],
    trees: ['#7a8f45', '#6a8040'],
    treeChance: 0.08,
    heightScale: 0.9,
    litWindows: 0.08,
    tanks: 0.35,
    clouds: { count: 8, color: '#fff2dc', opacity: 0.6 },
    skyline: 'shrines',
    skylineColor: '#c8845a',
    domeColor: '#2a9fb0',
  },

  // Peshawar: crisp late afternoon over the brick old city, carved wooden balconies on the houses,
  // the bare, jagged mountains toward the Khyber Pass on the horizon.
  peshawar: {
    seed: 71,
    sky: { top: '#3a6aa8', middle: '#9ec2e0', horizon: '#f0d6b0', sun: '#fff2d8' },
    sunDir: [0.7, 0.28, -0.65],
    fog: { color: '#e3cdb0', near: 320, far: 1700 },
    hemi: { sky: '#d8e6f4', ground: '#8a6a50', intensity: 2.0 },
    sunLight: { color: '#ffe0b8', intensity: 2.6 },
    exposure: 1.05,
    ground: '#a8865e',
    walls: ['#a65a3e', '#b8694a', '#94503a', '#c48a62', '#8a5a42', '#d8b48a', '#7a4a36', '#c8a27a', '#e0c8a8'],
    trees: ['#6a8a48', '#5a7a40'],
    treeChance: 0.08,
    heightScale: 1.05,
    litWindows: 0.06,
    tanks: 0.3,
    balconies: 0.5,
    clouds: { count: 12, color: '#ffffff', opacity: 0.8 },
    skyline: 'mountains',
    skylineColor: '#8a7a70',
  },
};

THEMES.practice = THEMES.lahore;

export function themeFor(id) {
  return THEMES[id] || THEMES.lahore;
}
