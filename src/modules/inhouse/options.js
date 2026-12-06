// Slash-command option builders shared by several commands (loaded first: no other inhouse dependencies).

const gameChoice = (o) => o.setName('game').setDescription('Which game').setRequired(true)
  .addChoices({ name: 'League of Legends', value: 'lol' }, { name: 'Overwatch', value: 'ow' }, { name: 'Valorant', value: 'val' });

module.exports = { gameChoice };
