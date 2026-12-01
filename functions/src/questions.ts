export type OptionKey = 'A' | 'B' | 'C' | 'D';

export interface QuestionDefinition {
  index: number;
  id: string;
  prompt: string;
  options: Record<OptionKey, string>;
  correctOption: OptionKey;
  explanation: string;
}

export const EXAM_QUESTIONS: QuestionDefinition[] = [
  {
    index: 0,
    id: 'q1',
    prompt: 'Which HTTP status code indicates that a request succeeded and a new resource was created?',
    options: {
      A: '200 OK',
      B: '201 Created',
      C: '204 No Content',
      D: '301 Moved Permanently',
    },
    correctOption: 'B',
    explanation: '201 Created confirms that the request was fulfilled and resulted in one or more new resources being created.',
  },
  {
    index: 1,
    id: 'q2',
    prompt: 'What is the time complexity of searching for a target value in a sorted array using binary search?',
    options: {
      A: 'O(1)',
      B: 'O(n)',
      C: 'O(log n)',
      D: 'O(n log n)',
    },
    correctOption: 'C',
    explanation: 'Binary search halves the search interval at each comparison, giving logarithmic O(log n) worst-case complexity.',
  },
  {
    index: 2,
    id: 'q3',
    prompt: 'If a train travels 180 km in 2 hours and 30 minutes, what is its average speed?',
    options: {
      A: '68 km/h',
      B: '72 km/h',
      C: '75 km/h',
      D: '80 km/h',
    },
    correctOption: 'B',
    explanation: '2 hours 30 minutes equals 2.5 hours. Average speed = 180 / 2.5 = 72 km/h.',
  },
  {
    index: 3,
    id: 'q4',
    prompt: 'In relational databases, which SQL clause is used to filter grouped rows after aggregation?',
    options: {
      A: 'WHERE',
      B: 'ORDER BY',
      C: 'HAVING',
      D: 'DISTINCT',
    },
    correctOption: 'C',
    explanation: 'WHERE filters individual rows before grouping, whereas HAVING filters groups created by GROUP BY.',
  },
  {
    index: 4,
    id: 'q5',
    prompt: 'Which data structure follows the Last-In, First-Out (LIFO) principle?',
    options: {
      A: 'Queue',
      B: 'Stack',
      C: 'Min-Heap',
      D: 'Hash Table',
    },
    correctOption: 'B',
    explanation: 'A stack pushes and pops elements from the top, enforcing Last-In, First-Out ordering.',
  },
  {
    index: 5,
    id: 'q6',
    prompt: 'A store applies a 20% discount to a $150 item and then adds 10% sales tax. What is the final price?',
    options: {
      A: '$132',
      B: '$135',
      C: '$120',
      D: '$138',
    },
    correctOption: 'A',
    explanation: 'After a 20% discount, $150 becomes $120. Adding 10% tax ($12) yields $132.',
  },
  {
    index: 6,
    id: 'q7',
    prompt: 'Which protocol is primarily responsible for translating domain names into IP addresses?',
    options: {
      A: 'DHCP',
      B: 'ARP',
      C: 'DNS',
      D: 'ICMP',
    },
    correctOption: 'C',
    explanation: 'The Domain Name System (DNS) resolves human-readable hostnames to numerical IP addresses.',
  },
  {
    index: 7,
    id: 'q8',
    prompt: 'In JavaScript, which array method returns a new array containing only elements that pass a test function?',
    options: {
      A: 'map()',
      B: 'reduce()',
      C: 'forEach()',
      D: 'filter()',
    },
    correctOption: 'D',
    explanation: 'Array.prototype.filter() creates a shallow copy containing elements for which the callback returns true.',
  },
  {
    index: 8,
    id: 'q9',
    prompt: 'What is the next number in the sequence: 3, 7, 15, 31, 63, ...?',
    options: {
      A: '95',
      B: '125',
      C: '127',
      D: '129',
    },
    correctOption: 'C',
    explanation: 'Each term follows (2 × previous) + 1: (2 × 63) + 1 = 127.',
  },
  {
    index: 9,
    id: 'q10',
    prompt: 'Which CSS unit represents 1% of the dynamic viewport height, accounting for mobile browser toolbars?',
    options: {
      A: '1vh',
      B: '1dvh',
      C: '1rem',
      D: '1vmin',
    },
    correctOption: 'B',
    explanation: '1dvh adapts dynamically as mobile browser address bars expand or retract.',
  },
];
