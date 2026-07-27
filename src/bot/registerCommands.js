require('dotenv').config();
const { REST, Routes } = require('discord.js');
const logger = require('../utils/logger');

const commands = [
  {
    name: 'tutor',
    description: 'Find tutoring services for a subject at Rutgers Learning Centers',
    options: [
      {
        name: 'subject',
        type: 3,
        description: 'Subject you need help with (e.g. Calculus, Writing, Chemistry)',
        required: true
      },
      {
        name: 'campus',
        type: 3,
        description: 'Preferred campus (optional)',
        required: false,
        choices: [
          { name: 'College Ave', value: 'college_ave' },
          { name: 'Busch', value: 'busch' },
          { name: 'Livingston', value: 'livingston' },
          { name: 'Cook / Douglass', value: 'cook_douglass' }
        ]
      }
    ]
  },
  {
    name: 'resources',
    description: 'Browse study tips and academic resources from Rutgers Learning Centers',
    options: [
      {
        name: 'category',
        type: 3,
        description: 'Which category of resources?',
        required: false,
        choices: [
          { name: '🎯 Ace Your Exams',              value: 'ace-your-exams' },
          { name: '📚 Classroom Basics',            value: 'classroom-basics' },
          { name: '🎓 Graduate School',             value: 'graduate-school' },
          { name: '✏️ Grammar Fundamentals',        value: 'grammar-fundamentals' },
          { name: '💻 Online Learning',             value: 'online-learning' },
          { name: '🌿 Student Wellness',            value: 'student-wellness' },
          { name: '🧠 Study Smarter',              value: 'study-smarter' },
          { name: '⭐ Tips for Successful Students', value: 'tips-successful-students' },
          { name: '📝 Writing Tips',               value: 'writing-tips' },
        ]
      },
      {
        name: 'article',
        type: 3,
        description: 'Which article? (pick a category first, then type to search)',
        required: false,
        autocomplete: true
      }
    ]
  },
  {
    name: 'hours',
    description: 'Get Learning Center locations and hours of operation',
    options: [
      {
        name: 'campus',
        type: 3,
        description: 'Which campus? (optional — shows all if omitted)',
        required: false,
        choices: [
          { name: 'College Ave', value: 'college_ave' },
          { name: 'Busch', value: 'busch' },
          { name: 'Livingston', value: 'livingston' },
          { name: 'Cook / Douglass', value: 'cook_douglass' }
        ]
      }
    ]
  },
  {
    name: 'ask',
    description: 'Ask anything about Rutgers Learning Centers and academic support',
    options: [
      {
        name: 'question',
        type: 3,
        description: 'Your question about tutoring, resources, or academic support',
        required: true
      }
    ]
  },
  {
    name: 'help',
    description: 'Show all available commands',
    options: []
  }
];

async function registerCommands() {
  const token = process.env.DISCORD_TOKEN;
  const appId = process.env.DISCORD_APP_ID;

  if (!token) {
    logger.error('DISCORD_TOKEN is not set');
    process.exit(1);
  }
  if (!appId) {
    logger.error('DISCORD_APP_ID is not set');
    process.exit(1);
  }

  console.log('Token exists:', !!token);
  console.log('Token length:', token?.length);
  console.log('App ID:', appId);

  const rest = new REST({ version: '10' }).setToken(token);

  try {
    logger.info('Registering slash commands...');
    const data = await rest.put(Routes.applicationCommands(appId), {
      body: commands
    });
    logger.info('Successfully registered', data.length, 'command(s)');
    process.exit(0);
  } catch (err) {
    logger.error('Failed to register commands:', err.message);
    process.exit(1);
  }
}

registerCommands();