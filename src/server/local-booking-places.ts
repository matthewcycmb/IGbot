// Hand-reviewed merchant-owned sites. Published menu prices in CAD are
// informational only. A fresh quote and explicit approval are still required.
export type LocalBookingPlace = {
  id: string;
  name: string;
  area: string;
  address: string;
  website: string;
  bookingUrl: string;
  service: string;
  priceCents?: number;
  sources: readonly string[];
};
const directory: readonly (LocalBookingPlace & { aliases: readonly string[] })[] = [
  {
    id: 'ramis-cut-coquitlam',
    name: "Rami's Cut Barber Shop",
    area: 'Coquitlam',
    address: '110-1190 Pinetree Way, Coquitlam',
    website: 'https://ramiscut.ca/',
    bookingUrl: 'https://booksy.com/en-ca/5548_rami-s-cut-barbershop-coquitlam_barbershop_508608_coquitlam',
    service: 'Adult Haircut',
    priceCents: 3100,
    sources: ['https://ramiscut.ca/', 'https://ramiscut.ca/shops/coquitlam/'],
    aliases: ["Rami's Cut", 'Ramis Cut'],
  },
  {
    id: 'alibaba-fade',
    name: 'Alibaba Fade & Trends Co.',
    area: 'Coquitlam',
    address: '101-2986 Burlington Dr, Coquitlam',
    website: 'https://www.alibabafade.com/',
    bookingUrl: 'https://booksy.com/en-ca/15506_alibaba-fade-trends-co_barbershop_508608_coquitlam',
    service: 'Haircut',
    priceCents: 4500,
    sources: ['https://www.alibabafade.com/'],
    aliases: ['Alibaba Fade', 'Alibaba Fade & Trends'],
  },
  {
    id: 'seol-hair',
    name: 'Seol Hair',
    area: 'Coquitlam',
    address: '102-2970 Glen Dr, Coquitlam',
    website: 'https://www.seolhair.ca/',
    bookingUrl: 'https://app.squareup.com/appointments/book/4dvyvy1ozqvln4/LWBJFZ6X8K4C2/start',
    service: 'Men’s Haircut + Style',
    priceCents: 4000,
    sources: ['https://www.seolhair.ca/', 'https://www.seolhair.ca/barbershop'],
    aliases: ['Seol'],
  },
  {
    id: 'prestigious',
    name: 'Prestigious Hair Studio',
    area: 'Coquitlam',
    address: '102-2786 Barnet Hwy, Coquitlam',
    website: 'https://www.prestigioushairstudio.com/',
    bookingUrl: 'https://book.squareup.com/appointments/4rfb5oxvr860jg/location/L01EM3EK0PCFJ/services',
    service: 'Regular Haircut',
    sources: ['https://www.prestigioushairstudio.com/'],
    aliases: ['Prestigious'],
  },
  {
    id: 'gentlemen-box',
    name: 'Gentlemen Box Barbershop',
    area: 'Coquitlam',
    address: '102-1112 Austin Ave, Coquitlam',
    website: 'https://armanscut.com/',
    bookingUrl: 'https://app.squareup.com/appointments/book/pedywy27qpojq7/4Q7QJPMHW63W5/start',
    service: "Men's Haircut",
    sources: ['https://armanscut.com/'],
    aliases: ['Gentlemen Box', "Arman's Cut"],
  },
  {
    id: 'vancut',
    name: 'Vancut Hair Salon',
    area: 'Coquitlam',
    address: '107-2957 Glen Dr, Coquitlam',
    website: 'https://www.vancut.ca/',
    bookingUrl: 'https://www.vancut.ca/book-an-appointment',
    service: 'Gentlemen’s Premium Cut and Style',
    sources: [
      'https://www.vancut.ca/',
      'https://www.vancut.ca/services',
      'https://www.vancut.ca/book-an-appointment',
    ],
    aliases: ['Vancut'],
  },
  {
    id: 'nextcut',
    name: 'Next Cut Barbershop',
    area: 'Port Coquitlam',
    address: '4130-2180 Kelly Ave, Port Coquitlam',
    website: 'https://nextcutbarbershop.ca/',
    bookingUrl: 'https://nextcut.setmore.com/',
    service: 'Haircut',
    priceCents: 2700,
    sources: [
      'https://nextcutbarbershop.ca/',
      'https://nextcutbarbershop.ca/contact/',
      'https://nextcutbarbershop.ca/services/',
      'https://booking.setmore.com/scheduleappointment/9ba591ba-8ee6-43b3-b604-6daa8b0ffd7f',
    ],
    aliases: ['NextCut', 'Next Cut', 'NextCut Barber Shop'],
  },
  {
    id: 'juniors',
    name: "Junior's Barbershop",
    area: 'Port Coquitlam',
    address: '160-820 Village Dr, Port Coquitlam',
    website: 'https://juniorsbarbers.com/barbershop/',
    bookingUrl: 'https://squareup.com/appointments/book/seahc4289mpxyb/LQ5RHS4X54QK0/services',
    service: 'Regular Cut',
    priceCents: 5000,
    sources: ['https://juniorsbarbers.com/barbershop/'],
    aliases: ["Junior's", 'Juniors'],
  },
  {
    id: 'bleached',
    name: 'Bleached Salon',
    area: 'Port Coquitlam',
    address: '120-855 Village Dr, Port Coquitlam',
    website: 'https://bleachedsalon.ca/',
    bookingUrl: 'https://phorest.com/book/salons/bleachedsalon',
    service: 'The Basic',
    sources: [
      'https://bleachedsalon.ca/',
      'https://bleachedsalon.ca/location',
      'https://bleachedsalon.ca/cutting',
    ],
    aliases: ['Bleached'],
  },
  {
    id: 'jj-barbershop',
    name: 'JJ Barbershop',
    area: 'Port Moody',
    address: '2533 Clarke St, Port Moody',
    website: 'https://hairsalonportmoody.ca/',
    bookingUrl: 'https://www.yocale.com/widget/jj-barbershop',
    service: 'Men’s Haircut',
    sources: ['https://hairsalonportmoody.ca/', 'https://hairsalonportmoody.ca/services-page/'],
    aliases: ['JJ Barber', 'JJ Barber Shop'],
  },
  {
    id: 'mint-hair-lounge',
    name: 'Mint Hair Lounge',
    area: 'Port Moody',
    address: '2723 Clarke St, Port Moody',
    website: 'https://minthairlounge.ca/',
    bookingUrl: 'https://phorest.com/book/salons/minthairlounge',
    service: 'Barber Cut',
    sources: [
      'https://minthairlounge.ca/',
      'https://minthairlounge.ca/services/',
      'https://minthairlounge.ca/book-your-appointment/',
    ],
    aliases: ['Mint Hair'],
  },
  {
    id: 'mr-mustache',
    name: 'Mr. Mustache Barbershop',
    area: 'Burnaby',
    address: '4429 Kingsway, Burnaby',
    website: 'https://mrmustachebarbershop.com/burnaby/',
    bookingUrl: 'https://mrmustachebarbershopacademy.setmore.com/',
    service: "Men's Haircut",
    priceCents: 2500,
    sources: ['https://mrmustachebarbershop.com/burnaby/'],
    aliases: ['Mr Mustache', 'Mr. Mustache Barbershop & Academy'],
  },
  {
    id: 'blurred',
    name: 'Blurred Barbershop',
    area: 'Burnaby',
    address: '3733 Laurel St, Burnaby',
    website: 'https://blurredbarbershop.com/',
    bookingUrl: 'https://blurred.setmore.com/',
    service: 'Haircut',
    sources: ['https://blurredbarbershop.com/'],
    aliases: ['Blurred'],
  },
  {
    id: 'diplex',
    name: 'Diplex Studio',
    area: 'Burnaby',
    address: '234-9855 Austin Ave, Burnaby',
    website: 'https://diplexstudio.com/',
    bookingUrl: 'https://diplexstudio.setmore.com/',
    service: 'Hair Cut & Styling',
    sources: [
      'https://diplexstudio.com/',
      'https://booking.setmore.com/scheduleappointment/63dc5027-6fa5-492b-b751-6dff8e77da6c',
      'https://diplexstudio.setmore.com/',
    ],
    aliases: ['Diplex'],
  },
  {
    id: 'gold-star-fade',
    name: 'Gold Star Fade',
    area: 'New Westminster',
    address: '704 6th St, New Westminster',
    website: 'https://goldstarfade.ca/',
    bookingUrl: 'https://goldstarfade.setmore.com/',
    service: 'Skin fade & style ( Detailed Cut )',
    sources: ['https://goldstarfade.ca/', 'https://goldstarfade.setmore.com/'],
    aliases: ['Gold Star Fade New West'],
  },
  {
    id: 'tiger-grooming',
    name: 'Tiger Grooming & Beauty Lounge',
    area: 'New Westminster',
    address: '615 Carnarvon St, New Westminster',
    website: 'https://tigerhairlounge.com/',
    bookingUrl: 'https://book.squareup.com/appointments/ws7pbcg7y5uqdh/location/LJYAGHK5TRR50/services',
    service: "Men's Haircut",
    sources: ['https://tigerhairlounge.com/'],
    aliases: ['Tiger Hair Lounge', 'Tiger Grooming'],
  },
  {
    id: 'mitm',
    name: 'Man in the Mirror Barbers Lounge',
    area: 'New Westminster',
    address: '620 12th St, New Westminster',
    website: 'https://mitmbarbers.com/',
    bookingUrl: 'https://mitmbarbers.setmore.com/',
    service: 'Scissors only haircut.',
    sources: ['https://mitmbarbers.com/', 'https://mitmbarbers.setmore.com/'],
    aliases: ['Man in the Mirror', 'MITM'],
  },
  {
    id: 'ramis-cut-poco',
    name: "Rami's Cut Barber Shop",
    area: 'Port Coquitlam',
    address: '112-2540 Shaughnessy St, Port Coquitlam',
    website: 'https://ramiscut.ca/',
    bookingUrl:
      'https://booksy.com/en-ca/5532_rami-s-cut-barbershop-port-coquitlam_barbershop_526999_port-coquitlam',
    service: 'Adult Haircut',
    priceCents: 3100,
    sources: ['https://ramiscut.ca/', 'https://ramiscut.ca/shops/port-coquitlam/'],
    aliases: ["Rami's Cut", 'Ramis Cut'],
  },
  {
    id: 'blurryfades',
    name: 'Blurry Fades Barbershop',
    area: 'New Westminster',
    address: '103-1015 Columbia St, New Westminster',
    website: 'https://blurryfades.setmore.com/',
    bookingUrl: 'https://blurryfades.setmore.com/',
    service: 'Haircut Classic & Style',
    sources: ['https://blurryfades.setmore.com/'],
    aliases: ['Blurry Fades'],
  },
  {
    id: 'asmarbarbershop',
    name: 'Asmar Barbershop',
    area: 'New Westminster',
    address: '723 12th St, New Westminster',
    website: 'https://asmarbarbershop.setmore.com/',
    bookingUrl: 'https://asmarbarbershop.setmore.com/',
    service: 'Regular haircut',
    sources: ['https://asmarbarbershop.setmore.com/'],
    aliases: ['Asmar'],
  },
  {
    id: 'vossbarberlounge',
    name: 'Voss Barber Lounge',
    area: 'Surrey',
    address: '101-10331 150 St, Surrey',
    website: 'https://vossbarberlounge.setmore.com/',
    bookingUrl: 'https://vossbarberlounge.setmore.com/',
    service: 'Detailed HairCut',
    sources: ['https://vossbarberlounge.setmore.com/'],
    aliases: ['Voss Barber'],
  },
  {
    id: 'newyorkbarbershopmarine',
    name: 'New York Barbershop',
    area: 'North Vancouver',
    address: '976 Marine Drive, North Vancouver',
    website: 'https://newyorkbarbershop.ca/',
    bookingUrl: 'https://newyorkbarbershopmarine.setmore.com/',
    service: 'Regular haircut',
    sources: ['https://newyorkbarbershop.ca/', 'https://newyorkbarbershopmarine.setmore.com/'],
    aliases: ['New York Barber Shop'],
  },
  {
    id: 'barronbarberco',
    name: 'Barron Barber Co.',
    area: 'Surrey',
    address: '3211 152 Street, Surrey',
    website: 'https://barronbarberco.setmore.com/',
    bookingUrl: 'https://barronbarberco.setmore.com/',
    service: 'Haircut + Style',
    sources: ['https://barronbarberco.setmore.com/'],
    aliases: ['Barron Barber'],
  },
  {
    id: 'gorgeoushaircut',
    name: 'Gorgeous Hair Cut',
    area: 'Surrey',
    address: '15150 Fraser Hwy, Surrey',
    website: 'https://gorgeoushaircut.setmore.com/',
    bookingUrl: 'https://gorgeoushaircut.setmore.com/',
    service: 'Haircut',
    sources: ['https://gorgeoushaircut.setmore.com/'],
    aliases: ['Gorgeous Hair Cut'],
  },
  {
    id: 'blendscobarbershop',
    name: 'Blends&Co. Barbershop',
    area: 'Port Moody',
    address: '2504 St. John’s St, Port Moody',
    website: 'https://blends-co-barbershop.myshopify.com/',
    bookingUrl: 'https://blendscobarbershop.setmore.com/',
    service: 'Regular Men’s Haircut/ Fade',
    sources: ['https://blends-co-barbershop.myshopify.com/', 'https://blendscobarbershop.setmore.com/'],
    aliases: ['Blends and Co', 'Blends & Co. Barbershop'],
  },
];
const normalize = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[.'’]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const city = (s: string) => {
  const key = normalize(s).replace(/(?: british columbia| bc)?(?: canada)?$/, '');
  return key === 'poco' ? 'port coquitlam' : key === 'new west' ? 'new westminster' : key;
};
export const localBookingPlaces: readonly LocalBookingPlace[] = directory;
export function localHaircuts(query: string, area = ''): LocalBookingPlace[] {
  if (query.length > 96 || area.length > 60 || /[<>@:/\\\p{C}]/u.test(query + area)) return [];
  const name = normalize(query);
  const where = city(area);
  if (!name || (area && !where)) return [];
  const generic =
    /^(?:barbers?|barber shops?|barbershops?|hair salons?|hair ?cuts?|mens hair ?cuts?|hairdressers?)$/.test(
      name,
    );
  if (generic && !where) return [];
  return directory.filter((p) => {
    const place = normalize(p.area);
    if (
      where &&
      where !== place &&
      !(where === 'tri cities' && ['coquitlam', 'port coquitlam', 'port moody'].includes(place))
    )
      return false;
    return (
      generic ||
      [p.name, ...p.aliases].some((alias) =>
        [normalize(alias), normalize(alias) + ' ' + place, normalize(alias) + ' in ' + place].includes(name),
      )
    );
  });
}
