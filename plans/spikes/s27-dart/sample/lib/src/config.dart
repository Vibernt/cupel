class Config {
  final String name;
  Config(this.name);
  static Config load() {
    return Config('default');
  }
}
