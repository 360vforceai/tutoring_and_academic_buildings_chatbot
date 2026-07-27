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
    description: 'Get study tips and academic resources from Rutgers Learning Centers',
    options: [
      {
        name: 'topic',
        type: 3,
        description: 'Topic you want resources for (optional)',
        required: false,
        choices: [
          { name: 'Note Taking', value: 'note_taking' },
          { name: 'Test Prep', value: 'test_prep' },
          { name: 'Time Management', value: 'time_management' },
          { name: 'Reading Strategies', value: 'reading_strategies' },
          { name: 'Academic Integrity', value: 'academic_integrity' },
          { name: 'Study Groups', value: 'study_groups' }
        ]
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