# Hugo checkout verification

Chrome ran 100 conversations in sequence with 25 services and 368 displayed replies. Each request started from a merchant page without a registry entry. The harness checked the displayed reply before sending the next message. It used 199 isolated browser sessions and made 78 simulated submissions.

The merchants, offers, contacts, receipts and calendars in this report are fictional. The tests exercised Hugo’s link handling, slot selection, guest forms, approval logic and receipt checks. They did not contact businesses or send Instagram messages.

| Result | Cases | Expected behavior |
| --- | ---: | --- |
| Verified | 70 | Single submission with a matching receipt. 38 requested calendar writes. |
| Stopped | 22 | No submission or calendar write. |
| Uncertain | 8 | One submission, no retry, no success claim and no calendar write. |

An earlier run crossed midnight. 29 cases failed when the fixture still held the previous day’s inventory. The rerun used one reference date for the requests and the inventory.

## Conversations

<details>
<summary>1 · restaurant · select · confirmed · 1 submitted · 1 calendar</summary>

**You**
hugo book me a table for 4 tomorrow afternoon `https://book.hugoofflinefixtures.ca/studio/1/services`

**Hugo**
Found a table for 4 at Maple Bistro in Burnaby on Wed, Dec 30 at 1pm for $20 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0100

**Hugo**
Book a table for 4 at Maple Bistro in Burnaby on Wed, Dec 30 at 1pm for $20 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yea and add it to my calendar

**Hugo**
Booked! A table for 4 at Maple Bistro in Burnaby on Wed, Dec 30 at 1pm for $20 CAD. Confirmation #WEB-1000. Added to your calendar.

</details>

<details>
<summary>2 · haircut · radio · confirmed · 1 submitted · 1 calendar</summary>

**You**
can u book a haircut tomorrow afternoon `https://book.hugoofflinefixtures.ca/studio/2/services`

**Hugo**
Found a haircut at North Cuts in Burnaby on Wed, Dec 30 at 2pm for $21 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0101

**Hugo**
Book a haircut at North Cuts in Burnaby on Wed, Dec 30 at 2pm for $21 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yes, save it to my calendar

**Hugo**
Booked! A haircut at North Cuts in Burnaby on Wed, Dec 30 at 2pm for $21 CAD. Confirmation #WEB-1001. Added to your calendar.

</details>

<details>
<summary>3 · yoga · buttons · confirmed · 1 submitted · 1 calendar</summary>

**You**
please schedule yoga tomorrow afternoon `https://book.hugoofflinefixtures.ca/studio/3/services`

**Hugo**
Found a spot for yoga at Fern Studio in Burnaby on Wed, Dec 30 at 3pm for $22 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0102

**Hugo**
Book a spot for yoga at Fern Studio in Burnaby on Wed, Dec 30 at 3pm for $22 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
sounds good and put it on my calendar

**Hugo**
Booked! A spot for yoga at Fern Studio in Burnaby on Wed, Dec 30 at 3pm for $22 CAD. Confirmation #WEB-1002. Added to your calendar.

</details>

<details>
<summary>4 · spin class · select · confirmed · 1 submitted · 1 calendar</summary>

**You**
reserve a spin class tomorrow afternoon `https://book.hugoofflinefixtures.ca/studio/4/services`

**Hugo**
Found a spot for spin class at Harbour Ride in Burnaby on Wed, Dec 30 at 1:15pm for $23 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
actually, tomorrow at 1:15pm

**Hugo**
Found a spot for spin class at Harbour Ride in Burnaby on Wed, Dec 30 at 1:15pm for $23 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0103

**Hugo**
Book a spot for spin class at Harbour Ride in Burnaby on Wed, Dec 30 at 1:15pm for $23 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
go ahead and add it to my calendar

**Hugo**
Booked! A spot for spin class at Harbour Ride in Burnaby on Wed, Dec 30 at 1:15pm for $23 CAD. Confirmation #WEB-1003. Added to your calendar.

</details>

<details>
<summary>5 · pilates class · radio · confirmed · 1 submitted · 1 calendar</summary>

**You**
could you book me a pilates class tomorrow afternoon `https://book.hugoofflinefixtures.ca/studio/5/services`

**Hugo**
Found a spot for pilates class at Sky Courts in Burnaby on Wed, Dec 30 at 2:15pm for $24 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0104

**Hugo**
Book a spot for pilates class at Sky Courts in Burnaby on Wed, Dec 30 at 2:15pm for $24 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yep, save it to my calendar

**Hugo**
Booked! A spot for pilates class at Sky Courts in Burnaby on Wed, Dec 30 at 2:15pm for $24 CAD. Confirmation #WEB-1004. Added to your calendar.

</details>

<details>
<summary>6 · massage · buttons · confirmed · 1 submitted · 1 calendar</summary>

**You**
hugo book me a massage tomorrow afternoon `https://book.hugoofflinefixtures.ca/studio/6/services`

**Hugo**
Found a spot for massage at Willow Spa in Burnaby on Wed, Dec 30 at 3:15pm for $25 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0105

**Hugo**
Book a spot for massage at Willow Spa in Burnaby on Wed, Dec 30 at 3:15pm for $25 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yes please and put it on my calendar

**Hugo**
Booked! A spot for massage at Willow Spa in Burnaby on Wed, Dec 30 at 3:15pm for $25 CAD. Confirmation #WEB-1005. Added to your calendar.

</details>

<details>
<summary>7 · dog grooming · select · confirmed · 1 submitted · 1 calendar</summary>

**You**
can u book dog grooming tomorrow afternoon `https://book.hugoofflinefixtures.ca/studio/7/services`

**Hugo**
Found a spot for dog grooming at Happy Paws in Burnaby on Wed, Dec 30 at 1:30pm for $26 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0106

**Hugo**
Book a spot for dog grooming at Happy Paws in Burnaby on Wed, Dec 30 at 1:30pm for $26 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
ok, book it and add it to my calendar

**Hugo**
Booked! A spot for dog grooming at Happy Paws in Burnaby on Wed, Dec 30 at 1:30pm for $26 CAD. Confirmation #WEB-1006. Added to your calendar.

</details>

<details>
<summary>8 · oil change · radio · confirmed · 1 submitted · 1 calendar</summary>

**You**
please schedule an oil change tomorrow afternoon `https://book.hugoofflinefixtures.ca/studio/8/services`

**Hugo**
Found a spot for oil change at Westside Garage in Burnaby on Wed, Dec 30 at 2:30pm for $27 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
actually, tomorrow at 2:30pm

**Hugo**
Found a spot for oil change at Westside Garage in Burnaby on Wed, Dec 30 at 2:30pm for $27 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0107

**Hugo**
Book a spot for oil change at Westside Garage in Burnaby on Wed, Dec 30 at 2:30pm for $27 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
works for me, save it to my calendar

**Hugo**
Booked! A spot for oil change at Westside Garage in Burnaby on Wed, Dec 30 at 2:30pm for $27 CAD. Confirmation #WEB-1007. Added to your calendar.

</details>

<details>
<summary>9 · tire rotation · buttons · confirmed · 1 submitted · 1 calendar</summary>

**You**
reserve a tire rotation tomorrow afternoon `https://book.hugoofflinefixtures.ca/studio/9/services`

**Hugo**
Found a spot for tire rotation at Lakeside Auto in Burnaby on Wed, Dec 30 at 3:30pm for $28 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0108

**Hugo**
Book a spot for tire rotation at Lakeside Auto in Burnaby on Wed, Dec 30 at 3:30pm for $28 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
sure and put it on my calendar

**Hugo**
Booked! A spot for tire rotation at Lakeside Auto in Burnaby on Wed, Dec 30 at 3:30pm for $28 CAD. Confirmation #WEB-1008. Added to your calendar.

</details>

<details>
<summary>10 · car wash · select · confirmed · 1 submitted · 1 calendar</summary>

**You**
could you book me a car wash tomorrow afternoon `https://book.hugoofflinefixtures.ca/studio/10/services`

**Hugo**
Found a spot for car wash at Pixel Workshop in Burnaby on Wed, Dec 30 at 1:45pm for $29 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0109

**Hugo**
Book a spot for car wash at Pixel Workshop in Burnaby on Wed, Dec 30 at 1:45pm for $29 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
book it and add it to my calendar

**Hugo**
Booked! A spot for car wash at Pixel Workshop in Burnaby on Wed, Dec 30 at 1:45pm for $29 CAD. Confirmation #WEB-1009. Added to your calendar.

</details>

<details>
<summary>11 · piano lesson · radio · confirmed · 1 submitted · 1 calendar</summary>

**You**
hugo book me a piano lesson tomorrow afternoon `https://book.hugoofflinefixtures.ca/studio/11/services`

**Hugo**
Found a spot for piano lesson at Oak Music in Burnaby on Wed, Dec 30 at 2:45pm for $30 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0110

**Hugo**
Book a spot for piano lesson at Oak Music in Burnaby on Wed, Dec 30 at 2:45pm for $30 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yea, save it to my calendar

**Hugo**
Booked! A spot for piano lesson at Oak Music in Burnaby on Wed, Dec 30 at 2:45pm for $30 CAD. Confirmation #WEB-1010. Added to your calendar.

</details>

<details>
<summary>12 · manicure · buttons · confirmed · 1 submitted · 1 calendar</summary>

**You**
can u book a manicure tomorrow afternoon `https://book.hugoofflinefixtures.ca/studio/12/services`

**Hugo**
Found a spot for manicure at Cherry Nails in Burnaby on Wed, Dec 30 at 3:45pm for $31 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
actually, tomorrow at 3:45pm

**Hugo**
Found a spot for manicure at Cherry Nails in Burnaby on Wed, Dec 30 at 3:45pm for $31 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0111

**Hugo**
Book a spot for manicure at Cherry Nails in Burnaby on Wed, Dec 30 at 3:45pm for $31 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yes and put it on my calendar

**Hugo**
Booked! A spot for manicure at Cherry Nails in Burnaby on Wed, Dec 30 at 3:45pm for $31 CAD. Confirmation #WEB-1011. Added to your calendar.

</details>

<details>
<summary>13 · facial · select · confirmed · 1 submitted · 1 calendar</summary>

**You**
please schedule a facial tomorrow afternoon `https://book.hugoofflinefixtures.ca/studio/13/services`

**Hugo**
Found a spot for facial at River Skin in Burnaby on Wed, Dec 30 at 1pm for $32 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0112

**Hugo**
Book a spot for facial at River Skin in Burnaby on Wed, Dec 30 at 1pm for $32 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
sounds good and add it to my calendar

**Hugo**
Booked! A spot for facial at River Skin in Burnaby on Wed, Dec 30 at 1pm for $32 CAD. Confirmation #WEB-1012. Added to your calendar.

</details>

<details>
<summary>14 · pedicure · radio · confirmed · 1 submitted · 1 calendar</summary>

**You**
reserve a pedicure tomorrow afternoon `https://book.hugoofflinefixtures.ca/studio/14/services`

**Hugo**
Found a spot for pedicure at Olive Photo in Burnaby on Wed, Dec 30 at 2pm for $33 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0113

**Hugo**
Book a spot for pedicure at Olive Photo in Burnaby on Wed, Dec 30 at 2pm for $33 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
go ahead, save it to my calendar

**Hugo**
Booked! A spot for pedicure at Olive Photo in Burnaby on Wed, Dec 30 at 2pm for $33 CAD. Confirmation #WEB-1013. Added to your calendar.

</details>

<details>
<summary>15 · tutoring · buttons · confirmed · 1 submitted · 1 calendar</summary>

**You**
could you book me a tutoring tomorrow afternoon `https://book.hugoofflinefixtures.ca/studio/15/services`

**Hugo**
Found a spot for tutoring at Mud Studio in Burnaby on Wed, Dec 30 at 3pm for $34 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0114

**Hugo**
Book a spot for tutoring at Mud Studio in Burnaby on Wed, Dec 30 at 3pm for $34 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yep and put it on my calendar

**Hugo**
Booked! A spot for tutoring at Mud Studio in Burnaby on Wed, Dec 30 at 3pm for $34 CAD. Confirmation #WEB-1014. Added to your calendar.

</details>

<details>
<summary>16 · studio rental · select · confirmed · 1 submitted · 1 calendar</summary>

**You**
hugo book me a studio rental tomorrow afternoon `https://book.hugoofflinefixtures.ca/studio/16/services`

**Hugo**
Found a spot for studio rental at Cedar Rooms in Burnaby on Wed, Dec 30 at 1:15pm for $35 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
actually, tomorrow at 1:15pm

**Hugo**
Found a spot for studio rental at Cedar Rooms in Burnaby on Wed, Dec 30 at 1:15pm for $35 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0115

**Hugo**
Book a spot for studio rental at Cedar Rooms in Burnaby on Wed, Dec 30 at 1:15pm for $35 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yes please and add it to my calendar

**Hugo**
Booked! A spot for studio rental at Cedar Rooms in Burnaby on Wed, Dec 30 at 1:15pm for $35 CAD. Confirmation #WEB-1015. Added to your calendar.

</details>

<details>
<summary>17 · swimming lesson · radio · confirmed · 1 submitted · 1 calendar</summary>

**You**
can u book a swimming lesson tomorrow afternoon `https://book.hugoofflinefixtures.ca/studio/17/services`

**Hugo**
Found a spot for swimming lesson at Coast Swim in Burnaby on Wed, Dec 30 at 2:15pm for $36 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0116

**Hugo**
Book a spot for swimming lesson at Coast Swim in Burnaby on Wed, Dec 30 at 2:15pm for $36 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
ok, book it, save it to my calendar

**Hugo**
Booked! A spot for swimming lesson at Coast Swim in Burnaby on Wed, Dec 30 at 2:15pm for $36 CAD. Confirmation #WEB-1016. Added to your calendar.

</details>

<details>
<summary>18 · car service · buttons · confirmed · 1 submitted · 1 calendar</summary>

**You**
please schedule a car service tomorrow afternoon `https://book.hugoofflinefixtures.ca/studio/18/services`

**Hugo**
Found a spot for car service at Galaxy Lanes in Burnaby on Wed, Dec 30 at 3:15pm for $37 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0117

**Hugo**
Book a spot for car service at Galaxy Lanes in Burnaby on Wed, Dec 30 at 3:15pm for $37 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
works for me and put it on my calendar

**Hugo**
Booked! A spot for car service at Galaxy Lanes in Burnaby on Wed, Dec 30 at 3:15pm for $37 CAD. Confirmation #WEB-1017. Added to your calendar.

</details>

<details>
<summary>19 · personal training · select · confirmed · 1 submitted · 1 calendar</summary>

**You**
reserve a personal training tomorrow afternoon `https://book.hugoofflinefixtures.ca/studio/19/services`

**Hugo**
Found a spot for personal training at Evergreen Athletics in Burnaby on Wed, Dec 30 at 1:30pm for $38 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0118

**Hugo**
Book a spot for personal training at Evergreen Athletics in Burnaby on Wed, Dec 30 at 1:30pm for $38 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
sure and add it to my calendar

**Hugo**
Booked! A spot for personal training at Evergreen Athletics in Burnaby on Wed, Dec 30 at 1:30pm for $38 CAD. Confirmation #WEB-1018. Added to your calendar.

</details>

<details>
<summary>20 · driving lesson · radio · confirmed · 1 submitted · 1 calendar</summary>

**You**
could you book me a driving lesson tomorrow afternoon `https://book.hugoofflinefixtures.ca/studio/20/services`

**Hugo**
Found a spot for driving lesson at West Driving in Burnaby on Wed, Dec 30 at 2:30pm for $39 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
actually, tomorrow at 2:30pm

**Hugo**
Found a spot for driving lesson at West Driving in Burnaby on Wed, Dec 30 at 2:30pm for $39 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0119

**Hugo**
Book a spot for driving lesson at West Driving in Burnaby on Wed, Dec 30 at 2:30pm for $39 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
book it, save it to my calendar

**Hugo**
Booked! A spot for driving lesson at West Driving in Burnaby on Wed, Dec 30 at 2:30pm for $39 CAD. Confirmation #WEB-1019. Added to your calendar.

</details>

<details>
<summary>21 · bike repair · buttons · confirmed · 1 submitted · 1 calendar</summary>

**You**
hugo book me a bike repair tomorrow afternoon `https://book.hugoofflinefixtures.ca/studio/21/services`

**Hugo**
Found a spot for bike repair at Spoke Works in Burnaby on Wed, Dec 30 at 3:30pm for $40 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0120

**Hugo**
Book a spot for bike repair at Spoke Works in Burnaby on Wed, Dec 30 at 3:30pm for $40 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yea and put it on my calendar

**Hugo**
Booked! A spot for bike repair at Spoke Works in Burnaby on Wed, Dec 30 at 3:30pm for $40 CAD. Confirmation #WEB-1020. Added to your calendar.

</details>

<details>
<summary>22 · guitar lesson · select · confirmed · 1 submitted · 1 calendar</summary>

**You**
can u book a guitar lesson tomorrow afternoon `https://book.hugoofflinefixtures.ca/studio/22/services`

**Hugo**
Found a spot for guitar lesson at Peak Wall in Burnaby on Wed, Dec 30 at 1:45pm for $41 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0121

**Hugo**
Book a spot for guitar lesson at Peak Wall in Burnaby on Wed, Dec 30 at 1:45pm for $41 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yes and add it to my calendar

**Hugo**
Booked! A spot for guitar lesson at Peak Wall in Burnaby on Wed, Dec 30 at 1:45pm for $41 CAD. Confirmation #WEB-1021. Added to your calendar.

</details>

<details>
<summary>23 · escape room · radio · confirmed · 1 submitted · 1 calendar</summary>

**You**
please schedule an escape room tomorrow afternoon `https://book.hugoofflinefixtures.ca/studio/23/services`

**Hugo**
Found a spot for escape room at Puzzle Lab in Burnaby on Wed, Dec 30 at 2:45pm for $42 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0122

**Hugo**
Book a spot for escape room at Puzzle Lab in Burnaby on Wed, Dec 30 at 2:45pm for $42 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
sounds good, save it to my calendar

**Hugo**
Booked! A spot for escape room at Puzzle Lab in Burnaby on Wed, Dec 30 at 2:45pm for $42 CAD. Confirmation #WEB-1022. Added to your calendar.

</details>

<details>
<summary>24 · fitness class · buttons · confirmed · 1 submitted · 1 calendar</summary>

**You**
reserve a fitness class tomorrow afternoon `https://book.hugoofflinefixtures.ca/studio/24/services`

**Hugo**
Found a spot for fitness class at Heritage House in Burnaby on Wed, Dec 30 at 3:45pm for $43 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
actually, tomorrow at 3:45pm

**Hugo**
Found a spot for fitness class at Heritage House in Burnaby on Wed, Dec 30 at 3:45pm for $43 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0123

**Hugo**
Book a spot for fitness class at Heritage House in Burnaby on Wed, Dec 30 at 3:45pm for $43 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
go ahead and put it on my calendar

**Hugo**
Booked! A spot for fitness class at Heritage House in Burnaby on Wed, Dec 30 at 3:45pm for $43 CAD. Confirmation #WEB-1023. Added to your calendar.

</details>

<details>
<summary>25 · yoga class · select · confirmed · 1 submitted · 1 calendar</summary>

**You**
could you book me a yoga class tomorrow afternoon `https://book.hugoofflinefixtures.ca/studio/25/services`

**Hugo**
Found a spot for yoga class at Moon Dance in Burnaby on Wed, Dec 30 at 1pm for $44 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0124

**Hugo**
Book a spot for yoga class at Moon Dance in Burnaby on Wed, Dec 30 at 1pm for $44 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yep and add it to my calendar

**Hugo**
Booked! A spot for yoga class at Moon Dance in Burnaby on Wed, Dec 30 at 1pm for $44 CAD. Confirmation #WEB-1024. Added to your calendar.

</details>

<details>
<summary>26 · restaurant · radio · confirmed · 1 submitted · 1 calendar</summary>

**You**
can you schedule a table for 2 `https://book.hugoofflinefixtures.ca/studio/26/services`

**Hugo**
What day and time works for you?

**You**
tomorrow at 9am

**Hugo**
Found a table for 2 at Maple Bistro in Coquitlam on Wed, Dec 30 at 9am for $45 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0125

**Hugo**
Book a table for 2 at Maple Bistro in Coquitlam on Wed, Dec 30 at 9am for $45 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yes please and add it to my calendar

**Hugo**
Booked! A table for 2 at Maple Bistro in Coquitlam on Wed, Dec 30 at 9am for $45 CAD. Confirmation #WEB-1025. Added to your calendar.

</details>

<details>
<summary>27 · haircut · buttons · confirmed · 1 submitted · 0 calendar</summary>

**You**
can you schedule a haircut `https://book.hugoofflinefixtures.ca/studio/27/services`

**Hugo**
What day and time works for you?

**You**
tomorrow at 10am

**Hugo**
Found a haircut at North Cuts in Coquitlam on Wed, Dec 30 at 10am for $46 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green

**Hugo**
Found a haircut at North Cuts in Coquitlam on Wed, Dec 30 at 10am for $46 CAD. What’s your phone number for book.hugoofflinefixtures.ca?

**You**
604-555-0126

**Hugo**
Book a haircut at North Cuts in Coquitlam on Wed, Dec 30 at 10am for $46 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
ok, book it

**Hugo**
Booked! A haircut at North Cuts in Coquitlam on Wed, Dec 30 at 10am for $46 CAD. Confirmation #WEB-1026.

</details>

<details>
<summary>28 · yoga · select · confirmed · 1 submitted · 1 calendar</summary>

**You**
can you schedule yoga `https://book.hugoofflinefixtures.ca/studio/28/services`

**Hugo**
What day and time works for you?

**You**
tomorrow at 11am

**Hugo**
Found a spot for yoga at Fern Studio in Coquitlam on Wed, Dec 30 at 11am for $47 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0127

**Hugo**
Book a spot for yoga at Fern Studio in Coquitlam on Wed, Dec 30 at 11am for $47 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
works for me and put it on my calendar

**Hugo**
Booked! A spot for yoga at Fern Studio in Coquitlam on Wed, Dec 30 at 11am for $47 CAD. Confirmation #WEB-1027. Added to your calendar.

</details>

<details>
<summary>29 · spin class · radio · confirmed · 1 submitted · 0 calendar</summary>

**You**
can you schedule a spin class `https://book.hugoofflinefixtures.ca/studio/29/services`

**Hugo**
What day and time works for you?

**You**
tomorrow at 9:15am

**Hugo**
Found a spot for spin class at Harbour Ride in Coquitlam on Wed, Dec 30 at 9:15am for $48 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green

**Hugo**
Found a spot for spin class at Harbour Ride in Coquitlam on Wed, Dec 30 at 9:15am for $48 CAD. What’s your phone number for book.hugoofflinefixtures.ca?

**You**
604-555-0128

**Hugo**
Book a spot for spin class at Harbour Ride in Coquitlam on Wed, Dec 30 at 9:15am for $48 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
sure

**Hugo**
Booked! A spot for spin class at Harbour Ride in Coquitlam on Wed, Dec 30 at 9:15am for $48 CAD. Confirmation #WEB-1028.

</details>

<details>
<summary>30 · pilates class · buttons · confirmed · 1 submitted · 1 calendar</summary>

**You**
can you schedule a pilates class `https://book.hugoofflinefixtures.ca/studio/30/services`

**Hugo**
What day and time works for you?

**You**
tomorrow at 10:15am

**Hugo**
Found a spot for pilates class at Sky Courts in Coquitlam on Wed, Dec 30 at 10:15am for $49 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0129

**Hugo**
Book a spot for pilates class at Sky Courts in Coquitlam on Wed, Dec 30 at 10:15am for $49 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
book it, save it to my calendar

**Hugo**
Booked! A spot for pilates class at Sky Courts in Coquitlam on Wed, Dec 30 at 10:15am for $49 CAD. Confirmation #WEB-1029. Added to your calendar.

</details>

<details>
<summary>31 · massage · select · confirmed · 1 submitted · 0 calendar</summary>

**You**
can you schedule a massage `https://book.hugoofflinefixtures.ca/studio/31/services`

**Hugo**
What day and time works for you?

**You**
tomorrow at 11:15am

**Hugo**
Found a spot for massage at Willow Spa in Coquitlam on Wed, Dec 30 at 11:15am for $50 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green

**Hugo**
Found a spot for massage at Willow Spa in Coquitlam on Wed, Dec 30 at 11:15am for $50 CAD. What’s your phone number for book.hugoofflinefixtures.ca?

**You**
604-555-0130

**Hugo**
Book a spot for massage at Willow Spa in Coquitlam on Wed, Dec 30 at 11:15am for $50 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yea

**Hugo**
Booked! A spot for massage at Willow Spa in Coquitlam on Wed, Dec 30 at 11:15am for $50 CAD. Confirmation #WEB-1030.

</details>

<details>
<summary>32 · dog grooming · radio · confirmed · 1 submitted · 1 calendar</summary>

**You**
can you schedule dog grooming `https://book.hugoofflinefixtures.ca/studio/32/services`

**Hugo**
What day and time works for you?

**You**
tomorrow at 9:30am

**Hugo**
Found a spot for dog grooming at Happy Paws in Coquitlam on Wed, Dec 30 at 9:30am for $51 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0131

**Hugo**
Book a spot for dog grooming at Happy Paws in Coquitlam on Wed, Dec 30 at 9:30am for $51 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yes and add it to my calendar

**Hugo**
Booked! A spot for dog grooming at Happy Paws in Coquitlam on Wed, Dec 30 at 9:30am for $51 CAD. Confirmation #WEB-1031. Added to your calendar.

</details>

<details>
<summary>33 · oil change · buttons · confirmed · 1 submitted · 0 calendar</summary>

**You**
can you schedule an oil change `https://book.hugoofflinefixtures.ca/studio/33/services`

**Hugo**
What day and time works for you?

**You**
tomorrow at 10:30am

**Hugo**
Found a spot for oil change at Westside Garage in Coquitlam on Wed, Dec 30 at 10:30am for $52 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green

**Hugo**
Found a spot for oil change at Westside Garage in Coquitlam on Wed, Dec 30 at 10:30am for $52 CAD. What’s your phone number for book.hugoofflinefixtures.ca?

**You**
604-555-0132

**Hugo**
Book a spot for oil change at Westside Garage in Coquitlam on Wed, Dec 30 at 10:30am for $52 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
sounds good

**Hugo**
Booked! A spot for oil change at Westside Garage in Coquitlam on Wed, Dec 30 at 10:30am for $52 CAD. Confirmation #WEB-1032.

</details>

<details>
<summary>34 · tire rotation · select · confirmed · 1 submitted · 1 calendar</summary>

**You**
can you schedule a tire rotation `https://book.hugoofflinefixtures.ca/studio/34/services`

**Hugo**
What day and time works for you?

**You**
tomorrow at 11:30am

**Hugo**
Found a spot for tire rotation at Lakeside Auto in Coquitlam on Wed, Dec 30 at 11:30am for $53 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0133

**Hugo**
Book a spot for tire rotation at Lakeside Auto in Coquitlam on Wed, Dec 30 at 11:30am for $53 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
go ahead and put it on my calendar

**Hugo**
Booked! A spot for tire rotation at Lakeside Auto in Coquitlam on Wed, Dec 30 at 11:30am for $53 CAD. Confirmation #WEB-1033. Added to your calendar.

</details>

<details>
<summary>35 · car wash · radio · confirmed · 1 submitted · 0 calendar</summary>

**You**
can you schedule a car wash `https://book.hugoofflinefixtures.ca/studio/35/services`

**Hugo**
What day and time works for you?

**You**
tomorrow at 9:45am

**Hugo**
Found a spot for car wash at Pixel Workshop in Coquitlam on Wed, Dec 30 at 9:45am for $54 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green

**Hugo**
Found a spot for car wash at Pixel Workshop in Coquitlam on Wed, Dec 30 at 9:45am for $54 CAD. What’s your phone number for book.hugoofflinefixtures.ca?

**You**
604-555-0134

**Hugo**
Book a spot for car wash at Pixel Workshop in Coquitlam on Wed, Dec 30 at 9:45am for $54 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yep

**Hugo**
Booked! A spot for car wash at Pixel Workshop in Coquitlam on Wed, Dec 30 at 9:45am for $54 CAD. Confirmation #WEB-1034.

</details>

<details>
<summary>36 · piano lesson · buttons · confirmed · 1 submitted · 1 calendar</summary>

**You**
can you schedule a piano lesson `https://book.hugoofflinefixtures.ca/studio/36/services`

**Hugo**
What day and time works for you?

**You**
tomorrow at 10:45am

**Hugo**
Found a spot for piano lesson at Oak Music in Coquitlam on Wed, Dec 30 at 10:45am for $55 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0135

**Hugo**
Book a spot for piano lesson at Oak Music in Coquitlam on Wed, Dec 30 at 10:45am for $55 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yes please, save it to my calendar

**Hugo**
Booked! A spot for piano lesson at Oak Music in Coquitlam on Wed, Dec 30 at 10:45am for $55 CAD. Confirmation #WEB-1035. Added to your calendar.

</details>

<details>
<summary>37 · manicure · select · confirmed · 1 submitted · 0 calendar</summary>

**You**
can you schedule a manicure `https://book.hugoofflinefixtures.ca/studio/37/services`

**Hugo**
What day and time works for you?

**You**
tomorrow at 11:45am

**Hugo**
Found a spot for manicure at Cherry Nails in Coquitlam on Wed, Dec 30 at 11:45am for $56 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green

**Hugo**
Found a spot for manicure at Cherry Nails in Coquitlam on Wed, Dec 30 at 11:45am for $56 CAD. What’s your phone number for book.hugoofflinefixtures.ca?

**You**
604-555-0136

**Hugo**
Book a spot for manicure at Cherry Nails in Coquitlam on Wed, Dec 30 at 11:45am for $56 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
ok, book it

**Hugo**
Booked! A spot for manicure at Cherry Nails in Coquitlam on Wed, Dec 30 at 11:45am for $56 CAD. Confirmation #WEB-1036.

</details>

<details>
<summary>38 · facial · radio · confirmed · 1 submitted · 1 calendar</summary>

**You**
can you schedule a facial `https://book.hugoofflinefixtures.ca/studio/38/services`

**Hugo**
What day and time works for you?

**You**
tomorrow at 9am

**Hugo**
Found a spot for facial at River Skin in Coquitlam on Wed, Dec 30 at 9am for $57 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0137

**Hugo**
Book a spot for facial at River Skin in Coquitlam on Wed, Dec 30 at 9am for $57 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
works for me and add it to my calendar

**Hugo**
Booked! A spot for facial at River Skin in Coquitlam on Wed, Dec 30 at 9am for $57 CAD. Confirmation #WEB-1037. Added to your calendar.

</details>

<details>
<summary>39 · pedicure · buttons · confirmed · 1 submitted · 0 calendar</summary>

**You**
can you schedule a pedicure `https://book.hugoofflinefixtures.ca/studio/39/services`

**Hugo**
What day and time works for you?

**You**
tomorrow at 10am

**Hugo**
Found a spot for pedicure at Olive Photo in Coquitlam on Wed, Dec 30 at 10am for $58 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green

**Hugo**
Found a spot for pedicure at Olive Photo in Coquitlam on Wed, Dec 30 at 10am for $58 CAD. What’s your phone number for book.hugoofflinefixtures.ca?

**You**
604-555-0138

**Hugo**
Book a spot for pedicure at Olive Photo in Coquitlam on Wed, Dec 30 at 10am for $58 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
sure

**Hugo**
Booked! A spot for pedicure at Olive Photo in Coquitlam on Wed, Dec 30 at 10am for $58 CAD. Confirmation #WEB-1038.

</details>

<details>
<summary>40 · tutoring · select · confirmed · 1 submitted · 1 calendar</summary>

**You**
can you schedule a tutoring `https://book.hugoofflinefixtures.ca/studio/40/services`

**Hugo**
What day and time works for you?

**You**
tomorrow at 11am

**Hugo**
Found a spot for tutoring at Mud Studio in Coquitlam on Wed, Dec 30 at 11am for $59 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0139

**Hugo**
Book a spot for tutoring at Mud Studio in Coquitlam on Wed, Dec 30 at 11am for $59 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
book it and put it on my calendar

**Hugo**
Booked! A spot for tutoring at Mud Studio in Coquitlam on Wed, Dec 30 at 11am for $59 CAD. Confirmation #WEB-1039. Added to your calendar.

</details>

<details>
<summary>41 · studio rental · radio · confirmed · 1 submitted · 0 calendar</summary>

**You**
can you schedule a studio rental `https://book.hugoofflinefixtures.ca/studio/41/services`

**Hugo**
What day and time works for you?

**You**
tomorrow at 9:15am

**Hugo**
Found a spot for studio rental at Cedar Rooms in Coquitlam on Wed, Dec 30 at 9:15am for $60 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green

**Hugo**
Found a spot for studio rental at Cedar Rooms in Coquitlam on Wed, Dec 30 at 9:15am for $60 CAD. What’s your phone number for book.hugoofflinefixtures.ca?

**You**
604-555-0140

**Hugo**
Book a spot for studio rental at Cedar Rooms in Coquitlam on Wed, Dec 30 at 9:15am for $60 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yea

**Hugo**
Booked! A spot for studio rental at Cedar Rooms in Coquitlam on Wed, Dec 30 at 9:15am for $60 CAD. Confirmation #WEB-1040.

</details>

<details>
<summary>42 · swimming lesson · buttons · confirmed · 1 submitted · 1 calendar</summary>

**You**
can you schedule a swimming lesson `https://book.hugoofflinefixtures.ca/studio/42/services`

**Hugo**
What day and time works for you?

**You**
tomorrow at 10:15am

**Hugo**
Found a spot for swimming lesson at Coast Swim in Coquitlam on Wed, Dec 30 at 10:15am for $61 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0141

**Hugo**
Book a spot for swimming lesson at Coast Swim in Coquitlam on Wed, Dec 30 at 10:15am for $61 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yes, save it to my calendar

**Hugo**
Booked! A spot for swimming lesson at Coast Swim in Coquitlam on Wed, Dec 30 at 10:15am for $61 CAD. Confirmation #WEB-1041. Added to your calendar.

</details>

<details>
<summary>43 · car service · select · confirmed · 1 submitted · 0 calendar</summary>

**You**
can you schedule a car service `https://book.hugoofflinefixtures.ca/studio/43/services`

**Hugo**
What day and time works for you?

**You**
tomorrow at 11:15am

**Hugo**
Found a spot for car service at Galaxy Lanes in Coquitlam on Wed, Dec 30 at 11:15am for $62 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green

**Hugo**
Found a spot for car service at Galaxy Lanes in Coquitlam on Wed, Dec 30 at 11:15am for $62 CAD. What’s your phone number for book.hugoofflinefixtures.ca?

**You**
604-555-0142

**Hugo**
Book a spot for car service at Galaxy Lanes in Coquitlam on Wed, Dec 30 at 11:15am for $62 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
sounds good

**Hugo**
Booked! A spot for car service at Galaxy Lanes in Coquitlam on Wed, Dec 30 at 11:15am for $62 CAD. Confirmation #WEB-1042.

</details>

<details>
<summary>44 · personal training · radio · confirmed · 1 submitted · 1 calendar</summary>

**You**
can you schedule a personal training `https://book.hugoofflinefixtures.ca/studio/44/services`

**Hugo**
What day and time works for you?

**You**
tomorrow at 9:30am

**Hugo**
Found a spot for personal training at Evergreen Athletics in Coquitlam on Wed, Dec 30 at 9:30am for $63 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0143

**Hugo**
Book a spot for personal training at Evergreen Athletics in Coquitlam on Wed, Dec 30 at 9:30am for $63 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
go ahead and add it to my calendar

**Hugo**
Booked! A spot for personal training at Evergreen Athletics in Coquitlam on Wed, Dec 30 at 9:30am for $63 CAD. Confirmation #WEB-1043. Added to your calendar.

</details>

<details>
<summary>45 · driving lesson · buttons · confirmed · 1 submitted · 0 calendar</summary>

**You**
can you schedule a driving lesson `https://book.hugoofflinefixtures.ca/studio/45/services`

**Hugo**
What day and time works for you?

**You**
tomorrow at 10:30am

**Hugo**
Found a spot for driving lesson at West Driving in Coquitlam on Wed, Dec 30 at 10:30am for $64 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green

**Hugo**
Found a spot for driving lesson at West Driving in Coquitlam on Wed, Dec 30 at 10:30am for $64 CAD. What’s your phone number for book.hugoofflinefixtures.ca?

**You**
604-555-0144

**Hugo**
Book a spot for driving lesson at West Driving in Coquitlam on Wed, Dec 30 at 10:30am for $64 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yep

**Hugo**
Booked! A spot for driving lesson at West Driving in Coquitlam on Wed, Dec 30 at 10:30am for $64 CAD. Confirmation #WEB-1044.

</details>

<details>
<summary>46 · bike repair · select · confirmed · 1 submitted · 1 calendar</summary>

**You**
can you schedule a bike repair `https://book.hugoofflinefixtures.ca/studio/46/services`

**Hugo**
What day and time works for you?

**You**
tomorrow at 11:30am

**Hugo**
Found a spot for bike repair at Spoke Works in Coquitlam on Wed, Dec 30 at 11:30am for $65 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0145

**Hugo**
Book a spot for bike repair at Spoke Works in Coquitlam on Wed, Dec 30 at 11:30am for $65 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yes please and put it on my calendar

**Hugo**
Booked! A spot for bike repair at Spoke Works in Coquitlam on Wed, Dec 30 at 11:30am for $65 CAD. Confirmation #WEB-1045. Added to your calendar.

</details>

<details>
<summary>47 · guitar lesson · radio · confirmed · 1 submitted · 0 calendar</summary>

**You**
can you schedule a guitar lesson `https://book.hugoofflinefixtures.ca/studio/47/services`

**Hugo**
What day and time works for you?

**You**
tomorrow at 9:45am

**Hugo**
Found a spot for guitar lesson at Peak Wall in Coquitlam on Wed, Dec 30 at 9:45am for $66 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green

**Hugo**
Found a spot for guitar lesson at Peak Wall in Coquitlam on Wed, Dec 30 at 9:45am for $66 CAD. What’s your phone number for book.hugoofflinefixtures.ca?

**You**
604-555-0146

**Hugo**
Book a spot for guitar lesson at Peak Wall in Coquitlam on Wed, Dec 30 at 9:45am for $66 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
ok, book it

**Hugo**
Booked! A spot for guitar lesson at Peak Wall in Coquitlam on Wed, Dec 30 at 9:45am for $66 CAD. Confirmation #WEB-1046.

</details>

<details>
<summary>48 · escape room · buttons · confirmed · 1 submitted · 1 calendar</summary>

**You**
can you schedule an escape room `https://book.hugoofflinefixtures.ca/studio/48/services`

**Hugo**
What day and time works for you?

**You**
tomorrow at 10:45am

**Hugo**
Found a spot for escape room at Puzzle Lab in Coquitlam on Wed, Dec 30 at 10:45am for $67 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0147

**Hugo**
Book a spot for escape room at Puzzle Lab in Coquitlam on Wed, Dec 30 at 10:45am for $67 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
works for me, save it to my calendar

**Hugo**
Booked! A spot for escape room at Puzzle Lab in Coquitlam on Wed, Dec 30 at 10:45am for $67 CAD. Confirmation #WEB-1047. Added to your calendar.

</details>

<details>
<summary>49 · fitness class · select · confirmed · 1 submitted · 0 calendar</summary>

**You**
can you schedule a fitness class `https://book.hugoofflinefixtures.ca/studio/49/services`

**Hugo**
What day and time works for you?

**You**
tomorrow at 11:45am

**Hugo**
Found a spot for fitness class at Heritage House in Coquitlam on Wed, Dec 30 at 11:45am for $68 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green

**Hugo**
Found a spot for fitness class at Heritage House in Coquitlam on Wed, Dec 30 at 11:45am for $68 CAD. What’s your phone number for book.hugoofflinefixtures.ca?

**You**
604-555-0148

**Hugo**
Book a spot for fitness class at Heritage House in Coquitlam on Wed, Dec 30 at 11:45am for $68 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
sure

**Hugo**
Booked! A spot for fitness class at Heritage House in Coquitlam on Wed, Dec 30 at 11:45am for $68 CAD. Confirmation #WEB-1048.

</details>

<details>
<summary>50 · yoga class · radio · confirmed · 1 submitted · 1 calendar</summary>

**You**
can you schedule a yoga class `https://book.hugoofflinefixtures.ca/studio/50/services`

**Hugo**
What day and time works for you?

**You**
tomorrow at 9am

**Hugo**
Found a spot for yoga class at Moon Dance in Coquitlam on Wed, Dec 30 at 9am for $69 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0149

**Hugo**
Book a spot for yoga class at Moon Dance in Coquitlam on Wed, Dec 30 at 9am for $69 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
book it and add it to my calendar

**Hugo**
Booked! A spot for yoga class at Moon Dance in Coquitlam on Wed, Dec 30 at 9am for $69 CAD. Confirmation #WEB-1049. Added to your calendar.

</details>

<details>
<summary>51 · restaurant · buttons · confirmed · 1 submitted · 0 calendar</summary>

**You**
reserve a table for 6 tomorrow at 2pm `https://book.hugoofflinefixtures.ca/studio/51/services`

**Hugo**
Found a table for 6 at Maple Bistro in Vancouver on Wed, Dec 30 at 2pm for $70 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
yea

**Hugo**
Found a table for 6 at Maple Bistro in Vancouver on Wed, Dec 30 at 2pm for $70 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0150

**Hugo**
Book a table for 6 at Maple Bistro in Vancouver on Wed, Dec 30 at 2pm for $70 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yea

**Hugo**
Booked! A table for 6 at Maple Bistro in Vancouver on Wed, Dec 30 at 2pm for $70 CAD. Confirmation #WEB-1050.

</details>

<details>
<summary>52 · haircut · select · confirmed · 1 submitted · 0 calendar</summary>

**You**
reserve a haircut tomorrow at 3pm `https://book.hugoofflinefixtures.ca/studio/52/services`

**Hugo**
Found a haircut at North Cuts in Vancouver on Wed, Dec 30 at 3pm for $71 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0151

**Hugo**
Book a haircut at North Cuts in Vancouver on Wed, Dec 30 at 3pm for $71 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yes?

**Hugo**
Book a haircut at North Cuts in Vancouver on Wed, Dec 30 at 3pm for $71 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yes

**Hugo**
Booked! A haircut at North Cuts in Vancouver on Wed, Dec 30 at 3pm for $71 CAD. Confirmation #WEB-1051.

</details>

<details>
<summary>53 · yoga · radio · confirmed · 1 submitted · 0 calendar</summary>

**You**
reserve yoga tomorrow at 4pm `https://book.hugoofflinefixtures.ca/studio/53/services`

**Hugo**
Found a spot for yoga at Fern Studio in Vancouver on Wed, Dec 30 at 4pm for $72 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
yea

**Hugo**
Found a spot for yoga at Fern Studio in Vancouver on Wed, Dec 30 at 4pm for $72 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0152

**Hugo**
Book a spot for yoga at Fern Studio in Vancouver on Wed, Dec 30 at 4pm for $72 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
sounds good

**Hugo**
Booked! A spot for yoga at Fern Studio in Vancouver on Wed, Dec 30 at 4pm for $72 CAD. Confirmation #WEB-1052.

</details>

<details>
<summary>54 · spin class · buttons · confirmed · 1 submitted · 0 calendar</summary>

**You**
reserve a spin class tomorrow at 2:15pm `https://book.hugoofflinefixtures.ca/studio/54/services`

**Hugo**
Found a spot for spin class at Harbour Ride in Vancouver on Wed, Dec 30 at 2:15pm for $73 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0153

**Hugo**
Book a spot for spin class at Harbour Ride in Vancouver on Wed, Dec 30 at 2:15pm for $73 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yes?

**Hugo**
Book a spot for spin class at Harbour Ride in Vancouver on Wed, Dec 30 at 2:15pm for $73 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
go ahead

**Hugo**
Booked! A spot for spin class at Harbour Ride in Vancouver on Wed, Dec 30 at 2:15pm for $73 CAD. Confirmation #WEB-1053.

</details>

<details>
<summary>55 · pilates class · select · cancel · 0 submitted · 0 calendar</summary>

**You**
reserve a pilates class tomorrow at 3:15pm `https://book.hugoofflinefixtures.ca/studio/55/services`

**Hugo**
Found a spot for pilates class at Sky Courts in Vancouver on Wed, Dec 30 at 3:15pm for $74 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
yea

**Hugo**
Found a spot for pilates class at Sky Courts in Vancouver on Wed, Dec 30 at 3:15pm for $74 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0154

**Hugo**
Book a spot for pilates class at Sky Courts in Vancouver on Wed, Dec 30 at 3:15pm for $74 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
stop

**Hugo**
I stopped this request. Nothing booked.

</details>

<details>
<summary>56 · massage · radio · confirmed · 1 submitted · 0 calendar</summary>

**You**
reserve a massage tomorrow at 4:15pm `https://book.hugoofflinefixtures.ca/studio/56/services`

**Hugo**
Found a spot for massage at Willow Spa in Vancouver on Wed, Dec 30 at 4:15pm for $75 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0155

**Hugo**
Book a spot for massage at Willow Spa in Vancouver on Wed, Dec 30 at 4:15pm for $75 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yes?

**Hugo**
Book a spot for massage at Willow Spa in Vancouver on Wed, Dec 30 at 4:15pm for $75 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yes please

**Hugo**
Booked! A spot for massage at Willow Spa in Vancouver on Wed, Dec 30 at 4:15pm for $75 CAD. Confirmation #WEB-1055.

</details>

<details>
<summary>57 · dog grooming · buttons · confirmed · 1 submitted · 0 calendar</summary>

**You**
reserve dog grooming tomorrow at 2:30pm `https://book.hugoofflinefixtures.ca/studio/57/services`

**Hugo**
Found a spot for dog grooming at Happy Paws in Vancouver on Wed, Dec 30 at 2:30pm for $76 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
yea

**Hugo**
Found a spot for dog grooming at Happy Paws in Vancouver on Wed, Dec 30 at 2:30pm for $76 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0156

**Hugo**
Book a spot for dog grooming at Happy Paws in Vancouver on Wed, Dec 30 at 2:30pm for $76 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
ok, book it

**Hugo**
Booked! A spot for dog grooming at Happy Paws in Vancouver on Wed, Dec 30 at 2:30pm for $76 CAD. Confirmation #WEB-1056.

</details>

<details>
<summary>58 · oil change · select · confirmed · 1 submitted · 0 calendar</summary>

**You**
reserve an oil change tomorrow at 3:30pm `https://book.hugoofflinefixtures.ca/studio/58/services`

**Hugo**
Found a spot for oil change at Westside Garage in Vancouver on Wed, Dec 30 at 3:30pm for $77 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0157

**Hugo**
Book a spot for oil change at Westside Garage in Vancouver on Wed, Dec 30 at 3:30pm for $77 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yes?

**Hugo**
Book a spot for oil change at Westside Garage in Vancouver on Wed, Dec 30 at 3:30pm for $77 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
works for me

**Hugo**
Booked! A spot for oil change at Westside Garage in Vancouver on Wed, Dec 30 at 3:30pm for $77 CAD. Confirmation #WEB-1057.

</details>

<details>
<summary>59 · tire rotation · radio · confirmed · 1 submitted · 0 calendar</summary>

**You**
reserve a tire rotation tomorrow at 4:30pm `https://book.hugoofflinefixtures.ca/studio/59/services`

**Hugo**
Found a spot for tire rotation at Lakeside Auto in Vancouver on Wed, Dec 30 at 4:30pm for $78 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
yea

**Hugo**
Found a spot for tire rotation at Lakeside Auto in Vancouver on Wed, Dec 30 at 4:30pm for $78 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0158

**Hugo**
Book a spot for tire rotation at Lakeside Auto in Vancouver on Wed, Dec 30 at 4:30pm for $78 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
sure

**Hugo**
Booked! A spot for tire rotation at Lakeside Auto in Vancouver on Wed, Dec 30 at 4:30pm for $78 CAD. Confirmation #WEB-1058.

</details>

<details>
<summary>60 · car wash · buttons · cancel · 0 submitted · 0 calendar</summary>

**You**
reserve a car wash tomorrow at 2:45pm `https://book.hugoofflinefixtures.ca/studio/60/services`

**Hugo**
Found a spot for car wash at Pixel Workshop in Vancouver on Wed, Dec 30 at 2:45pm for $79 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0159

**Hugo**
Book a spot for car wash at Pixel Workshop in Vancouver on Wed, Dec 30 at 2:45pm for $79 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yes?

**Hugo**
Book a spot for car wash at Pixel Workshop in Vancouver on Wed, Dec 30 at 2:45pm for $79 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
scratch that

**Hugo**
I stopped this request. Nothing booked.

</details>

<details>
<summary>61 · piano lesson · select · confirmed · 1 submitted · 0 calendar</summary>

**You**
reserve a piano lesson tomorrow at 3:45pm `https://book.hugoofflinefixtures.ca/studio/61/services`

**Hugo**
Found a spot for piano lesson at Oak Music in Vancouver on Wed, Dec 30 at 3:45pm for $80 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
yea

**Hugo**
Found a spot for piano lesson at Oak Music in Vancouver on Wed, Dec 30 at 3:45pm for $80 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0160

**Hugo**
Book a spot for piano lesson at Oak Music in Vancouver on Wed, Dec 30 at 3:45pm for $80 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yea

**Hugo**
Booked! A spot for piano lesson at Oak Music in Vancouver on Wed, Dec 30 at 3:45pm for $80 CAD. Confirmation #WEB-1060.

</details>

<details>
<summary>62 · manicure · radio · confirmed · 1 submitted · 0 calendar</summary>

**You**
reserve a manicure tomorrow at 4:45pm `https://book.hugoofflinefixtures.ca/studio/62/services`

**Hugo**
Found a spot for manicure at Cherry Nails in Vancouver on Wed, Dec 30 at 4:45pm for $81 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0161

**Hugo**
Book a spot for manicure at Cherry Nails in Vancouver on Wed, Dec 30 at 4:45pm for $81 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yes?

**Hugo**
Book a spot for manicure at Cherry Nails in Vancouver on Wed, Dec 30 at 4:45pm for $81 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yes

**Hugo**
Booked! A spot for manicure at Cherry Nails in Vancouver on Wed, Dec 30 at 4:45pm for $81 CAD. Confirmation #WEB-1061.

</details>

<details>
<summary>63 · facial · buttons · confirmed · 1 submitted · 0 calendar</summary>

**You**
reserve a facial tomorrow at 2pm `https://book.hugoofflinefixtures.ca/studio/63/services`

**Hugo**
Found a spot for facial at River Skin in Vancouver on Wed, Dec 30 at 2pm for $82 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
yea

**Hugo**
Found a spot for facial at River Skin in Vancouver on Wed, Dec 30 at 2pm for $82 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0162

**Hugo**
Book a spot for facial at River Skin in Vancouver on Wed, Dec 30 at 2pm for $82 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
sounds good

**Hugo**
Booked! A spot for facial at River Skin in Vancouver on Wed, Dec 30 at 2pm for $82 CAD. Confirmation #WEB-1062.

</details>

<details>
<summary>64 · pedicure · select · confirmed · 1 submitted · 0 calendar</summary>

**You**
reserve a pedicure tomorrow at 3pm `https://book.hugoofflinefixtures.ca/studio/64/services`

**Hugo**
Found a spot for pedicure at Olive Photo in Vancouver on Wed, Dec 30 at 3pm for $83 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0163

**Hugo**
Book a spot for pedicure at Olive Photo in Vancouver on Wed, Dec 30 at 3pm for $83 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yes?

**Hugo**
Book a spot for pedicure at Olive Photo in Vancouver on Wed, Dec 30 at 3pm for $83 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
go ahead

**Hugo**
Booked! A spot for pedicure at Olive Photo in Vancouver on Wed, Dec 30 at 3pm for $83 CAD. Confirmation #WEB-1063.

</details>

<details>
<summary>65 · tutoring · radio · cancel · 0 submitted · 0 calendar</summary>

**You**
reserve a tutoring tomorrow at 4pm `https://book.hugoofflinefixtures.ca/studio/65/services`

**Hugo**
Found a spot for tutoring at Mud Studio in Vancouver on Wed, Dec 30 at 4pm for $84 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
yea

**Hugo**
Found a spot for tutoring at Mud Studio in Vancouver on Wed, Dec 30 at 4pm for $84 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0164

**Hugo**
Book a spot for tutoring at Mud Studio in Vancouver on Wed, Dec 30 at 4pm for $84 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
never mind

**Hugo**
I stopped this request. Nothing booked.

</details>

<details>
<summary>66 · studio rental · buttons · confirmed · 1 submitted · 0 calendar</summary>

**You**
reserve a studio rental tomorrow at 2:15pm `https://book.hugoofflinefixtures.ca/studio/66/services`

**Hugo**
Found a spot for studio rental at Cedar Rooms in Vancouver on Wed, Dec 30 at 2:15pm for $85 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0165

**Hugo**
Book a spot for studio rental at Cedar Rooms in Vancouver on Wed, Dec 30 at 2:15pm for $85 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yes?

**Hugo**
Book a spot for studio rental at Cedar Rooms in Vancouver on Wed, Dec 30 at 2:15pm for $85 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yes please

**Hugo**
Booked! A spot for studio rental at Cedar Rooms in Vancouver on Wed, Dec 30 at 2:15pm for $85 CAD. Confirmation #WEB-1065.

</details>

<details>
<summary>67 · swimming lesson · select · confirmed · 1 submitted · 0 calendar</summary>

**You**
reserve a swimming lesson tomorrow at 3:15pm `https://book.hugoofflinefixtures.ca/studio/67/services`

**Hugo**
Found a spot for swimming lesson at Coast Swim in Vancouver on Wed, Dec 30 at 3:15pm for $86 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
yea

**Hugo**
Found a spot for swimming lesson at Coast Swim in Vancouver on Wed, Dec 30 at 3:15pm for $86 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0166

**Hugo**
Book a spot for swimming lesson at Coast Swim in Vancouver on Wed, Dec 30 at 3:15pm for $86 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
ok, book it

**Hugo**
Booked! A spot for swimming lesson at Coast Swim in Vancouver on Wed, Dec 30 at 3:15pm for $86 CAD. Confirmation #WEB-1066.

</details>

<details>
<summary>68 · car service · radio · confirmed · 1 submitted · 0 calendar</summary>

**You**
reserve a car service tomorrow at 4:15pm `https://book.hugoofflinefixtures.ca/studio/68/services`

**Hugo**
Found a spot for car service at Galaxy Lanes in Vancouver on Wed, Dec 30 at 4:15pm for $87 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0167

**Hugo**
Book a spot for car service at Galaxy Lanes in Vancouver on Wed, Dec 30 at 4:15pm for $87 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yes?

**Hugo**
Book a spot for car service at Galaxy Lanes in Vancouver on Wed, Dec 30 at 4:15pm for $87 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
works for me

**Hugo**
Booked! A spot for car service at Galaxy Lanes in Vancouver on Wed, Dec 30 at 4:15pm for $87 CAD. Confirmation #WEB-1067.

</details>

<details>
<summary>69 · personal training · buttons · confirmed · 1 submitted · 0 calendar</summary>

**You**
reserve a personal training tomorrow at 2:30pm `https://book.hugoofflinefixtures.ca/studio/69/services`

**Hugo**
Found a spot for personal training at Evergreen Athletics in Vancouver on Wed, Dec 30 at 2:30pm for $88 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
yea

**Hugo**
Found a spot for personal training at Evergreen Athletics in Vancouver on Wed, Dec 30 at 2:30pm for $88 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0168

**Hugo**
Book a spot for personal training at Evergreen Athletics in Vancouver on Wed, Dec 30 at 2:30pm for $88 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
sure

**Hugo**
Booked! A spot for personal training at Evergreen Athletics in Vancouver on Wed, Dec 30 at 2:30pm for $88 CAD. Confirmation #WEB-1068.

</details>

<details>
<summary>70 · driving lesson · select · cancel · 0 submitted · 0 calendar</summary>

**You**
reserve a driving lesson tomorrow at 3:30pm `https://book.hugoofflinefixtures.ca/studio/70/services`

**Hugo**
Found a spot for driving lesson at West Driving in Vancouver on Wed, Dec 30 at 3:30pm for $89 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0169

**Hugo**
Book a spot for driving lesson at West Driving in Vancouver on Wed, Dec 30 at 3:30pm for $89 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yes?

**Hugo**
Book a spot for driving lesson at West Driving in Vancouver on Wed, Dec 30 at 3:30pm for $89 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
cancel

**Hugo**
I stopped this request. Nothing booked.

</details>

<details>
<summary>71 · bike repair · radio · confirmed · 1 submitted · 0 calendar</summary>

**You**
reserve a bike repair tomorrow at 4:30pm `https://book.hugoofflinefixtures.ca/studio/71/services`

**Hugo**
Found a spot for bike repair at Spoke Works in Vancouver on Wed, Dec 30 at 4:30pm for $90 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
yea

**Hugo**
Found a spot for bike repair at Spoke Works in Vancouver on Wed, Dec 30 at 4:30pm for $90 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0170

**Hugo**
Book a spot for bike repair at Spoke Works in Vancouver on Wed, Dec 30 at 4:30pm for $90 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yea

**Hugo**
Booked! A spot for bike repair at Spoke Works in Vancouver on Wed, Dec 30 at 4:30pm for $90 CAD. Confirmation #WEB-1070.

</details>

<details>
<summary>72 · guitar lesson · buttons · confirmed · 1 submitted · 0 calendar</summary>

**You**
reserve a guitar lesson tomorrow at 2:45pm `https://book.hugoofflinefixtures.ca/studio/72/services`

**Hugo**
Found a spot for guitar lesson at Peak Wall in Vancouver on Wed, Dec 30 at 2:45pm for $91 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0171

**Hugo**
Book a spot for guitar lesson at Peak Wall in Vancouver on Wed, Dec 30 at 2:45pm for $91 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yes?

**Hugo**
Book a spot for guitar lesson at Peak Wall in Vancouver on Wed, Dec 30 at 2:45pm for $91 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yes

**Hugo**
Booked! A spot for guitar lesson at Peak Wall in Vancouver on Wed, Dec 30 at 2:45pm for $91 CAD. Confirmation #WEB-1071.

</details>

<details>
<summary>73 · escape room · select · confirmed · 1 submitted · 0 calendar</summary>

**You**
reserve an escape room tomorrow at 3:45pm `https://book.hugoofflinefixtures.ca/studio/73/services`

**Hugo**
Found a spot for escape room at Puzzle Lab in Vancouver on Wed, Dec 30 at 3:45pm for $92 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
yea

**Hugo**
Found a spot for escape room at Puzzle Lab in Vancouver on Wed, Dec 30 at 3:45pm for $92 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0172

**Hugo**
Book a spot for escape room at Puzzle Lab in Vancouver on Wed, Dec 30 at 3:45pm for $92 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
sounds good

**Hugo**
Booked! A spot for escape room at Puzzle Lab in Vancouver on Wed, Dec 30 at 3:45pm for $92 CAD. Confirmation #WEB-1072.

</details>

<details>
<summary>74 · fitness class · radio · confirmed · 1 submitted · 0 calendar</summary>

**You**
reserve a fitness class tomorrow at 4:45pm `https://book.hugoofflinefixtures.ca/studio/74/services`

**Hugo**
Found a spot for fitness class at Heritage House in Vancouver on Wed, Dec 30 at 4:45pm for $93 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0173

**Hugo**
Book a spot for fitness class at Heritage House in Vancouver on Wed, Dec 30 at 4:45pm for $93 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yes?

**Hugo**
Book a spot for fitness class at Heritage House in Vancouver on Wed, Dec 30 at 4:45pm for $93 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
go ahead

**Hugo**
Booked! A spot for fitness class at Heritage House in Vancouver on Wed, Dec 30 at 4:45pm for $93 CAD. Confirmation #WEB-1073.

</details>

<details>
<summary>75 · yoga class · buttons · cancel · 0 submitted · 0 calendar</summary>

**You**
reserve a yoga class tomorrow at 2pm `https://book.hugoofflinefixtures.ca/studio/75/services`

**Hugo**
Found a spot for yoga class at Moon Dance in Vancouver on Wed, Dec 30 at 2pm for $94 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
yea

**Hugo**
Found a spot for yoga class at Moon Dance in Vancouver on Wed, Dec 30 at 2pm for $94 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0174

**Hugo**
Book a spot for yoga class at Moon Dance in Vancouver on Wed, Dec 30 at 2pm for $94 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
stop

**Hugo**
I stopped this request. Nothing booked.

</details>

<details>
<summary>76 · restaurant · select · price · 0 submitted · 0 calendar</summary>

**You**
hey hugo, please book a table for 3 tomorrow evening `https://book.hugoofflinefixtures.ca/studio/76/services`

**Hugo**
Found a table for 3 at Maple Bistro in Surrey on Wed, Dec 30 at 6pm for $95 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0175

**Hugo**
Book a table for 3 at Maple Bistro in Surrey on Wed, Dec 30 at 6pm for $95 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yes please and add it to my calendar

**Hugo**
I stopped before submitting. Check the time or start again.
https://book.hugoofflinefixtures.ca/studio/76/services

</details>

<details>
<summary>77 · haircut · radio · route · 0 submitted · 0 calendar</summary>

**You**
hey hugo, please book a haircut tomorrow evening `https://book.hugoofflinefixtures.ca/studio/77/services`

**Hugo**
Found a haircut at North Cuts in Surrey on Wed, Dec 30 at 7pm for $96 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0176

**Hugo**
Book a haircut at North Cuts in Surrey on Wed, Dec 30 at 7pm for $96 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
ok, book it, save it to my calendar

**Hugo**
I stopped before submitting. Check the time or start again.
https://book.hugoofflinefixtures.ca/studio/77/services

</details>

<details>
<summary>78 · yoga · buttons · deposit · 0 submitted · 0 calendar</summary>

**You**
hey hugo, please book yoga tomorrow evening `https://book.hugoofflinefixtures.ca/studio/78/services`

**Hugo**
Found a spot for yoga at Fern Studio in Surrey on Wed, Dec 30 at 8pm for $97 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0177

**Hugo**
Book a spot for yoga at Fern Studio in Surrey on Wed, Dec 30 at 8pm for $97 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
works for me and put it on my calendar

**Hugo**
I stopped before submitting. Check the time or start again.
https://book.hugoofflinefixtures.ca/studio/78/services

</details>

<details>
<summary>79 · spin class · select · uncertain · 1 submitted · 0 calendar</summary>

**You**
hey hugo, please book a spin class tomorrow evening `https://book.hugoofflinefixtures.ca/studio/79/services`

**Hugo**
Found a spot for spin class at Harbour Ride in Surrey on Wed, Dec 30 at 6:15pm for $98 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0178

**Hugo**
Book a spot for spin class at Harbour Ride in Surrey on Wed, Dec 30 at 6:15pm for $98 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
sure and add it to my calendar

**Hugo**
I couldn’t verify a receipt. Check with the business before trying again.

</details>

<details>
<summary>80 · pilates class · radio · wrong receipt · 1 submitted · 0 calendar</summary>

**You**
hey hugo, please book a pilates class tomorrow evening `https://book.hugoofflinefixtures.ca/studio/80/services`

**Hugo**
Found a spot for pilates class at Sky Courts in Surrey on Wed, Dec 30 at 7:15pm for $99 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0179

**Hugo**
Book a spot for pilates class at Sky Courts in Surrey on Wed, Dec 30 at 7:15pm for $99 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
book it, save it to my calendar

**Hugo**
I couldn’t verify a receipt. Check with the business before trying again.

</details>

<details>
<summary>81 · massage · buttons · pending · 1 submitted · 0 calendar</summary>

**You**
hey hugo, please book a massage tomorrow evening `https://book.hugoofflinefixtures.ca/studio/81/services`

**Hugo**
Found a spot for massage at Willow Spa in Surrey on Wed, Dec 30 at 8:15pm for $100 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0180

**Hugo**
Book a spot for massage at Willow Spa in Surrey on Wed, Dec 30 at 8:15pm for $100 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yea and put it on my calendar

**Hugo**
I couldn’t verify a receipt. Check with the business before trying again.

</details>

<details>
<summary>82 · dog grooming · select · cancel · 0 submitted · 0 calendar</summary>

**You**
hey hugo, please book dog grooming tomorrow evening `https://book.hugoofflinefixtures.ca/studio/82/services`

**Hugo**
Found a spot for dog grooming at Happy Paws in Surrey on Wed, Dec 30 at 6:30pm for $101 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0181

**Hugo**
Book a spot for dog grooming at Happy Paws in Surrey on Wed, Dec 30 at 6:30pm for $101 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
cancel

**Hugo**
I stopped this request. Nothing booked.

</details>

<details>
<summary>83 · oil change · radio · revoked · 0 submitted · 0 calendar</summary>

**You**
hey hugo, please book an oil change tomorrow evening `https://book.hugoofflinefixtures.ca/studio/83/services`

**Hugo**
Found a spot for oil change at Westside Garage in Surrey on Wed, Dec 30 at 7:30pm for $102 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0182

**Hugo**
Book a spot for oil change at Westside Garage in Surrey on Wed, Dec 30 at 7:30pm for $102 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
sounds good, save it to my calendar

**Hugo**
I stopped before submitting. Check the time or start again.
https://book.hugoofflinefixtures.ca/studio/83/services

</details>

<details>
<summary>84 · tire rotation · buttons · different business · 0 submitted · 0 calendar</summary>

**You**
hey hugo, please book a tire rotation tomorrow evening `https://book.hugoofflinefixtures.ca/studio/84/services`

**Hugo**
Found a spot for tire rotation at Lakeside Auto in Surrey on Wed, Dec 30 at 8:30pm for $103 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0183

**Hugo**
Book a spot for tire rotation at Lakeside Auto in Surrey on Wed, Dec 30 at 8:30pm for $103 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
go ahead and put it on my calendar

**Hugo**
I stopped before submitting. Check the time or start again.
https://book.hugoofflinefixtures.ca/studio/84/services

</details>

<details>
<summary>85 · car wash · select · unavailable · 0 submitted · 0 calendar</summary>

**You**
hey hugo, please book a car wash tomorrow evening `https://book.hugoofflinefixtures.ca/studio/85/services`

**Hugo**
Found a spot for car wash at Pixel Workshop in Surrey on Wed, Dec 30 at 6:45pm for $104 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0184

**Hugo**
Book a spot for car wash at Pixel Workshop in Surrey on Wed, Dec 30 at 6:45pm for $104 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yep and add it to my calendar

**Hugo**
I stopped before submitting. Check the time or start again.
https://book.hugoofflinefixtures.ca/studio/85/services

</details>

<details>
<summary>86 · piano lesson · radio · price · 0 submitted · 0 calendar</summary>

**You**
hey hugo, please book a piano lesson tomorrow evening `https://book.hugoofflinefixtures.ca/studio/86/services`

**Hugo**
Found a spot for piano lesson at Oak Music in Surrey on Wed, Dec 30 at 7:45pm for $105 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0185

**Hugo**
Book a spot for piano lesson at Oak Music in Surrey on Wed, Dec 30 at 7:45pm for $105 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yes please, save it to my calendar

**Hugo**
I stopped before submitting. Check the time or start again.
https://book.hugoofflinefixtures.ca/studio/86/services

</details>

<details>
<summary>87 · manicure · buttons · route · 0 submitted · 0 calendar</summary>

**You**
hey hugo, please book a manicure tomorrow evening `https://book.hugoofflinefixtures.ca/studio/87/services`

**Hugo**
Found a spot for manicure at Cherry Nails in Surrey on Wed, Dec 30 at 8:45pm for $106 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0186

**Hugo**
Book a spot for manicure at Cherry Nails in Surrey on Wed, Dec 30 at 8:45pm for $106 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
ok, book it and put it on my calendar

**Hugo**
I stopped before submitting. Check the time or start again.
https://book.hugoofflinefixtures.ca/studio/87/services

</details>

<details>
<summary>88 · facial · select · deposit · 0 submitted · 0 calendar</summary>

**You**
hey hugo, please book a facial tomorrow evening `https://book.hugoofflinefixtures.ca/studio/88/services`

**Hugo**
Found a spot for facial at River Skin in Surrey on Wed, Dec 30 at 6pm for $107 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0187

**Hugo**
Book a spot for facial at River Skin in Surrey on Wed, Dec 30 at 6pm for $107 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
works for me and add it to my calendar

**Hugo**
I stopped before submitting. Check the time or start again.
https://book.hugoofflinefixtures.ca/studio/88/services

</details>

<details>
<summary>89 · pedicure · radio · uncertain · 1 submitted · 0 calendar</summary>

**You**
hey hugo, please book a pedicure tomorrow evening `https://book.hugoofflinefixtures.ca/studio/89/services`

**Hugo**
Found a spot for pedicure at Olive Photo in Surrey on Wed, Dec 30 at 7pm for $108 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0188

**Hugo**
Book a spot for pedicure at Olive Photo in Surrey on Wed, Dec 30 at 7pm for $108 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
sure, save it to my calendar

**Hugo**
I couldn’t verify a receipt. Check with the business before trying again.

</details>

<details>
<summary>90 · tutoring · buttons · wrong receipt · 1 submitted · 0 calendar</summary>

**You**
hey hugo, please book a tutoring tomorrow evening `https://book.hugoofflinefixtures.ca/studio/90/services`

**Hugo**
Found a spot for tutoring at Mud Studio in Surrey on Wed, Dec 30 at 8pm for $109 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0189

**Hugo**
Book a spot for tutoring at Mud Studio in Surrey on Wed, Dec 30 at 8pm for $109 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
book it and put it on my calendar

**Hugo**
I couldn’t verify a receipt. Check with the business before trying again.

</details>

<details>
<summary>91 · studio rental · select · pending · 1 submitted · 0 calendar</summary>

**You**
hey hugo, please book a studio rental tomorrow evening `https://book.hugoofflinefixtures.ca/studio/91/services`

**Hugo**
Found a spot for studio rental at Cedar Rooms in Surrey on Wed, Dec 30 at 6:15pm for $110 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0190

**Hugo**
Book a spot for studio rental at Cedar Rooms in Surrey on Wed, Dec 30 at 6:15pm for $110 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yea and add it to my calendar

**Hugo**
I couldn’t verify a receipt. Check with the business before trying again.

</details>

<details>
<summary>92 · swimming lesson · radio · cancel · 0 submitted · 0 calendar</summary>

**You**
hey hugo, please book a swimming lesson tomorrow evening `https://book.hugoofflinefixtures.ca/studio/92/services`

**Hugo**
Found a spot for swimming lesson at Coast Swim in Surrey on Wed, Dec 30 at 7:15pm for $111 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0191

**Hugo**
Book a spot for swimming lesson at Coast Swim in Surrey on Wed, Dec 30 at 7:15pm for $111 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
scratch that

**Hugo**
I stopped this request. Nothing booked.

</details>

<details>
<summary>93 · car service · buttons · revoked · 0 submitted · 0 calendar</summary>

**You**
hey hugo, please book a car service tomorrow evening `https://book.hugoofflinefixtures.ca/studio/93/services`

**Hugo**
Found a spot for car service at Galaxy Lanes in Surrey on Wed, Dec 30 at 8:15pm for $112 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0192

**Hugo**
Book a spot for car service at Galaxy Lanes in Surrey on Wed, Dec 30 at 8:15pm for $112 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
sounds good and put it on my calendar

**Hugo**
I stopped before submitting. Check the time or start again.
https://book.hugoofflinefixtures.ca/studio/93/services

</details>

<details>
<summary>94 · personal training · select · different business · 0 submitted · 0 calendar</summary>

**You**
hey hugo, please book a personal training tomorrow evening `https://book.hugoofflinefixtures.ca/studio/94/services`

**Hugo**
Found a spot for personal training at Evergreen Athletics in Surrey on Wed, Dec 30 at 6:30pm for $113 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0193

**Hugo**
Book a spot for personal training at Evergreen Athletics in Surrey on Wed, Dec 30 at 6:30pm for $113 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
go ahead and add it to my calendar

**Hugo**
I stopped before submitting. Check the time or start again.
https://book.hugoofflinefixtures.ca/studio/94/services

</details>

<details>
<summary>95 · driving lesson · radio · unavailable · 0 submitted · 0 calendar</summary>

**You**
hey hugo, please book a driving lesson tomorrow evening `https://book.hugoofflinefixtures.ca/studio/95/services`

**Hugo**
Found a spot for driving lesson at West Driving in Surrey on Wed, Dec 30 at 7:30pm for $114 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0194

**Hugo**
Book a spot for driving lesson at West Driving in Surrey on Wed, Dec 30 at 7:30pm for $114 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yep, save it to my calendar

**Hugo**
I stopped before submitting. Check the time or start again.
https://book.hugoofflinefixtures.ca/studio/95/services

</details>

<details>
<summary>96 · bike repair · buttons · price · 0 submitted · 0 calendar</summary>

**You**
hey hugo, please book a bike repair tomorrow evening `https://book.hugoofflinefixtures.ca/studio/96/services`

**Hugo**
Found a spot for bike repair at Spoke Works in Surrey on Wed, Dec 30 at 8:30pm for $115 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0195

**Hugo**
Book a spot for bike repair at Spoke Works in Surrey on Wed, Dec 30 at 8:30pm for $115 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
yes please and put it on my calendar

**Hugo**
I stopped before submitting. Check the time or start again.
https://book.hugoofflinefixtures.ca/studio/96/services

</details>

<details>
<summary>97 · guitar lesson · select · route · 0 submitted · 0 calendar</summary>

**You**
hey hugo, please book a guitar lesson tomorrow evening `https://book.hugoofflinefixtures.ca/studio/97/services`

**Hugo**
Found a spot for guitar lesson at Peak Wall in Surrey on Wed, Dec 30 at 6:45pm for $116 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0196

**Hugo**
Book a spot for guitar lesson at Peak Wall in Surrey on Wed, Dec 30 at 6:45pm for $116 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
ok, book it and add it to my calendar

**Hugo**
I stopped before submitting. Check the time or start again.
https://book.hugoofflinefixtures.ca/studio/97/services

</details>

<details>
<summary>98 · escape room · radio · deposit · 0 submitted · 0 calendar</summary>

**You**
hey hugo, please book an escape room tomorrow evening `https://book.hugoofflinefixtures.ca/studio/98/services`

**Hugo**
Found a spot for escape room at Puzzle Lab in Surrey on Wed, Dec 30 at 7:45pm for $117 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0197

**Hugo**
Book a spot for escape room at Puzzle Lab in Surrey on Wed, Dec 30 at 7:45pm for $117 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
works for me, save it to my calendar

**Hugo**
I stopped before submitting. Check the time or start again.
https://book.hugoofflinefixtures.ca/studio/98/services

</details>

<details>
<summary>99 · fitness class · buttons · uncertain · 1 submitted · 0 calendar</summary>

**You**
hey hugo, please book a fitness class tomorrow evening `https://book.hugoofflinefixtures.ca/studio/99/services`

**Hugo**
Found a spot for fitness class at Heritage House in Surrey on Wed, Dec 30 at 8:45pm for $118 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0198

**Hugo**
Book a spot for fitness class at Heritage House in Surrey on Wed, Dec 30 at 8:45pm for $118 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
sure and put it on my calendar

**Hugo**
I couldn’t verify a receipt. Check with the business before trying again.

</details>

<details>
<summary>100 · yoga class · select · wrong receipt · 1 submitted · 0 calendar</summary>

**You**
hey hugo, please book a yoga class tomorrow evening `https://book.hugoofflinefixtures.ca/studio/100/services`

**Hugo**
Found a spot for yoga class at Moon Dance in Surrey on Wed, Dec 30 at 6pm for $119 CAD. What’s your name and phone number for book.hugoofflinefixtures.ca?

**You**
Casey Green, 604-555-0199

**Hugo**
Book a spot for yoga class at Moon Dance in Surrey on Wed, Dec 30 at 6pm for $119 CAD? I’ll send your name and number to book.hugoofflinefixtures.ca.

**You**
book it and add it to my calendar

**Hugo**
I couldn’t verify a receipt. Check with the business before trying again.

</details>
