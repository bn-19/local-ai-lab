// Source-linked, offline visitor guide. Keep visit suggestions separate from live operations.
export const washington = {
  city: 'Washington, DC',
  checked: '2026-11-28',
  areas: {
    gallery: {
      name: 'National Gallery of Art campus',
      access:
        'Arrive on foot from Archives–Navy Memorial–Penn Quarter. The East and West Buildings connect underground. The Sculpture Garden is outside the West Building.',
    },
    castle: {
      name: 'South side of the National Mall',
      access:
        'Use Smithsonian station and follow the pedestrian paths around the Castle to the Haupt Garden and the neighboring galleries.',
    },
    quarter: {
      name: 'Penn Quarter',
      access:
        'Use Gallery Place–Chinatown. The two museums share the Reynolds Center, so you can move between their galleries indoors.',
    },
    hirshhorn: {
      name: 'Hirshhorn campus',
      access:
        'Explore the museum and sculpture garden on foot along the National Mall at 7th Street SW.',
    },
  },
  places: [
    [
      'west',
      'National Gallery of Art · West Building',
      'gallery',
      'indoor',
      'Spend some time with European paintings and American art in the West Building galleries.',
      'https://www.nga.gov/visit',
    ],
    [
      'east',
      'National Gallery of Art · East Building',
      'gallery',
      'indoor',
      'Explore the angular building and its modern and contemporary art galleries.',
      'https://www.nga.gov/about-us/our-campus',
    ],
    [
      'sculpture',
      'National Gallery of Art Sculpture Garden',
      'gallery',
      'outdoor',
      'Walk among large outdoor sculptures beside the West Building.',
      'https://www.nga.gov/visit',
    ],
    [
      'haupt',
      'Enid A. Haupt Garden',
      'castle',
      'outdoor',
      'Follow the brick paths through the formal garden behind the Smithsonian Castle.',
      'https://gardens.si.edu/gardens/haupt-garden/',
    ],
    [
      'asian',
      'National Museum of Asian Art',
      'castle',
      'indoor',
      'Browse the Asian art galleries adjoining the Haupt Garden.',
      'https://asia.si.edu/visit/',
    ],
    [
      'american',
      'Smithsonian American Art Museum',
      'quarter',
      'indoor',
      'Choose a few galleries of American art inside the historic Reynolds Center.',
      'https://americanart.si.edu/visit/saam',
    ],
    [
      'portrait',
      'National Portrait Gallery',
      'quarter',
      'indoor',
      'Explore portraits of people who shaped American history in the same building as the American Art Museum.',
      'https://npg.si.edu/visit/getting-here',
    ],
    [
      'hirshhorn',
      'Hirshhorn Museum',
      'hirshhorn',
      'indoor',
      'Explore modern and contemporary works inside the circular museum.',
      'https://www.si.edu/museums/hirshhorn-museum-and-sculpture-garden',
    ],
    [
      'hirshhorn-garden',
      'Hirshhorn Sculpture Garden',
      'hirshhorn',
      'outdoor',
      'Explore outdoor sculpture in the garden facing the museum.',
      'https://hirshhorn.si.edu/exhibitions/sculpture-garden-plaza',
    ],
  ].map(([id, name, area, setting, activity, url]) => ({ id, name, area, setting, activity, url })),
};
